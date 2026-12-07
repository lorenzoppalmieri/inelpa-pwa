-- ============================================================
-- v2.73 — MOVIMIENTOS DE PRODUCCIÓN PWA -> SAP (recibos y emisiones)
--
-- Hasta ahora lo que se terminaba en la PWA no volvía a SAP: no se hacía el
-- recibo de producción. Esto arma la COLA de movimientos. Quien los manda a
-- SAP es el worker (sap-worker/), que corre en una PC de INELPA con acceso a
-- la red de SAP: ni las tablets ni Supabase llegan al Service Layer.
--
--   tablet ── finaliza la tarea ──> tareas ──(disparador)──> sap_movimientos
--   laboratorio ── aprueba ──────> laboratorio ──(disparador)─┘
--   worker (PC INELPA) ── sap-movimientos (Edge Function) ── toma / informa
--                      └── Service Layer: POST InventoryGenExits / InventoryGenEntries
--
-- CUÁNDO SE GENERA UN RECIBO (decisión de Lorenzo, 07/12/2026):
--   · Semielaborado: al FINALIZAR cada tarea, por su cantidad, si:
--       - la OF vino de SAP y la tarea es de su artículo;
--       - la tarea es de la etapa que fabrica la pieza (pintar una cuba NO
--         genera otro recibo). Mismo criterio que lib/sectorSap.ts y
--         lib/loteProducido.ts: SI CAMBIA UNO, CAMBIA EL OTRO;
--       - la pieza salió OK en el control de calidad (con defecto no entra al
--         stock: queda en la PWA como no conformidad / retrabajo);
--       - no es reparación ni prototipo.
--   · Transformador (OF padre): al APROBARLO LABORATORIO, con su N° de serie.
--     Se agrega el lote de la parte activa que fue a ese trafo (puente PA->PO),
--     para la emisión manual del caso B del documento de ALAMO.
--
-- SEGURIDAD
--   · Nadie escribe la cola directo: la llenan los disparadores, la mueve el
--     worker por funciones que solo puede llamar el service_role (vía la Edge
--     Function con su propio token), y la planificación solo puede reintentar
--     o descartar por funciones que controlan el rol.
--   · Los disparadores NUNCA frenan el guardado de una tarea: si algo falla,
--     dejan un aviso en el log y la tarea se guarda igual. La cola offline de
--     las tablets no puede perder trabajo por culpa de SAP.
--
-- IDEMPOTENCIA: un recibo por origen (unique tipo+origen). Finalizar, reabrir
-- y volver a finalizar no duplica. El worker, además, verifica en SAP antes de
-- reintentar algo que pudo haber llegado (ver sap-worker/README.md).
--
-- Idempotente. ORDEN: correr ANTES de desplegar la Edge Function
-- sap-movimientos y de arrancar el worker. Solo INELPA-TEST por ahora.
-- Requiere v2.55 (tareas.cantidad), v2.70 (tareas.lote_producido) y v2.72.
-- ============================================================

-- ------------------------------------------------------------
-- 1) La cola
-- ------------------------------------------------------------
create table if not exists sap_movimientos (
  id                uuid primary key default gen_random_uuid(),
  tipo              text not null default 'recibo' check (tipo in ('recibo')),
  origen_tipo       text not null check (origen_tipo in ('tarea', 'laboratorio')),
  origen_id         text not null,                 -- id de la tarea o de la ficha de laboratorio
  orden_id          uuid references ordenes (id) on delete set null,
  doc_entry         int  not null,                 -- BaseEntry: DocEntry de la OF en SAP
  doc_num           text,                          -- N° de OF visible (solo para mostrar)
  item_code         text not null,
  cantidad          numeric(12,3) not null check (cantidad > 0),
  almacen           text,                          -- WarehouseCode del recibo (el de la OF)
  lote              text,                          -- lote de la pieza (si el artículo maneja lote)
  maneja_lote       boolean not null default false,
  serie             text,                          -- N° de serie del transformador
  lotes_componentes jsonb not null default '[]'::jsonb,  -- [{itemCode, lote}] para emisiones manuales
  fecha_doc         date not null,                 -- DocDate: el día real de la producción
  estado            text not null default 'pendiente'
                      check (estado in ('pendiente', 'enviando', 'ok', 'error', 'bloqueado', 'incierto', 'descartado')),
  intentos          int not null default 0,
  proximo_intento   timestamptz not null default now(),
  bloqueado_hasta   timestamptz,                   -- "lease" del worker mientras lo procesa
  worker            text,
  sap_doc_entry     int,                           -- recibo creado en SAP
  sap_doc_num       int,
  emisiones         jsonb,                         -- emisiones manuales hechas: [{itemCode, lote, cantidad, docEntry, docNum}]
  error_codigo      text,
  error_mensaje     text,
  descartado_por    text,
  creado_en         timestamptz not null default now(),
  enviado_en        timestamptz,
  confirmado_en     timestamptz,
  actualizado_en    timestamptz not null default now(),
  constraint sap_mov_un_recibo_por_origen unique (tipo, origen_tipo, origen_id)
);
create index if not exists idx_sap_mov_estado on sap_movimientos (estado, proximo_intento);
create index if not exists idx_sap_mov_orden  on sap_movimientos (orden_id);

comment on table sap_movimientos is
  'v2.73: cola de movimientos de producción hacia SAP (recibos, con sus emisiones manuales). La llenan disparadores; la procesa sap-worker.';

alter table sap_movimientos enable row level security;
drop policy if exists sel_sap_mov on sap_movimientos;
create policy sel_sap_mov on sap_movimientos for select to authenticated using (true);
-- Sin políticas de escritura: nadie escribe directo (solo disparadores y funciones).
revoke all on sap_movimientos from anon;
revoke insert, update, delete on sap_movimientos from authenticated;

-- ------------------------------------------------------------
-- 2) Reglas de etapa (espejo de lib/sectorSap.ts y AREA_DEMORA_POR_SECTOR)
-- ------------------------------------------------------------
create or replace function sap_area_sector(p_sector text) returns text
language sql immutable as $$
  select case
    when left(p_sector, 4) = 'bob_'                                       then 'bobinado'
    when p_sector in ('corte_conformado', 'soldadura_dist', 'soldadura_rural') then 'herreria'
    when left(p_sector, 8) = 'montaje_'                                   then 'montaje'
    when p_sector = 'lavado_pintura'                                      then 'pintura'
    else 'general' end
$$;

-- Etapa que FABRICA el artículo según su familia. null = SAP no lo indica
-- (se recibe en cualquier etapa). 'trafo' = se recibe al aprobar laboratorio.
create or replace function sap_area_articulo(p_item text) returns text
language sql immutable as $$
  select case
    when p_item ~ '^(TTD|TMR|TBR|TTR)'                                     then 'trafo'
    when p_item ~ '^(PARDIS|PARRUR)'                                       then 'montaje'
    when p_item ~ '^(BOBALT|BOBBAJ)'                                       then 'bobinado'
    when p_item ~ '^(CUBDIS|TANDIS|TAPDIS|CUBRUR|TANRUR|TAPRUR)'            then 'herreria'
    when p_item ~ '^(PRESUP|PREINF|PAT|CUBRZ|HER|TANSO[DI]|TANDES|TANBVS|TANTBV|ACCBRI|TAPDES|TAPVAI|HIECHA)' then 'herreria'
    else null end
$$;

-- ------------------------------------------------------------
-- 3) Recibo al FINALIZAR una tarea de semielaborado
-- ------------------------------------------------------------
create or replace function sap_mov_desde_tarea() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o        record;
  v_area   text;
  v_maneja boolean;
  v_lote   text;
begin
  if new.estado is distinct from 'finalizada' then return new; end if;
  if tg_op = 'UPDATE' and old.estado = 'finalizada' then return new; end if;   -- ya estaba finalizada
  if coalesce(new.tipo, 'fabricacion') <> 'fabricacion' or coalesce(new.es_prototipo, false) then return new; end if;
  if new.calidad_ok is false then return new; end if;                          -- con defecto: no entra al stock
  if new.orden_id is null then return new; end if;

  select id, sap_abs_entry, sap_doc_num, item_code, sap_warehouse, origen
    into o from ordenes where id = new.orden_id;
  if not found or o.origen is distinct from 'sap' or o.sap_abs_entry is null or o.item_code is null then return new; end if;
  if new.componente_codigo is distinct from o.item_code then return new; end if;

  v_area := sap_area_articulo(o.item_code);
  if v_area = 'trafo' then return new; end if;                                 -- el trafo va por laboratorio
  if v_area is not null and v_area <> sap_area_sector(new.sector_id) then return new; end if;

  select coalesce(a.maneja_lote, false) into v_maneja from sap_articulos a where a.item_code = o.item_code;
  v_maneja := coalesce(v_maneja, false);
  v_lote   := nullif(btrim(new.lote_producido), '');

  insert into sap_movimientos as m
    (tipo, origen_tipo, origen_id, orden_id, doc_entry, doc_num, item_code, cantidad, almacen,
     lote, maneja_lote, fecha_doc, estado, error_mensaje)
  values
    ('recibo', 'tarea', new.id::text, o.id, o.sap_abs_entry, o.sap_doc_num, o.item_code,
     coalesce(new.cantidad, 1), o.sap_warehouse, v_lote, v_maneja,
     (coalesce(new.fin_real, now()) at time zone 'America/Argentina/Buenos_Aires')::date,
     case when v_maneja and v_lote is null then 'bloqueado' else 'pendiente' end,
     case when v_maneja and v_lote is null then 'El artículo maneja lote en SAP y la tarea no tiene lote cargado.' end)
  on conflict (tipo, origen_tipo, origen_id) do update set
    -- Reabrir y volver a finalizar: si todavía NO se mandó, se corrige con lo nuevo.
    cantidad       = excluded.cantidad,
    lote           = excluded.lote,
    fecha_doc      = excluded.fecha_doc,
    estado         = case when m.estado = 'bloqueado' then excluded.estado else m.estado end,
    error_mensaje  = case when m.estado = 'bloqueado' then excluded.error_mensaje else m.error_mensaje end,
    actualizado_en = now()
  where m.estado in ('pendiente', 'bloqueado', 'error');
  return new;
exception when others then
  raise warning 'sap_mov_desde_tarea (tarea %): %', new.id, sqlerrm;
  return new;
end $$;

drop trigger if exists trg_sap_mov_tarea on tareas;
create trigger trg_sap_mov_tarea
  after insert or update of estado on tareas
  for each row execute function sap_mov_desde_tarea();

-- ------------------------------------------------------------
-- 4) Recibo del TRANSFORMADOR al aprobarlo laboratorio
-- ------------------------------------------------------------
create or replace function sap_mov_desde_laboratorio() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o          record;
  v_po_orig  uuid;
  v_pa_item  text;
  v_pa_lote  text;
  v_lotes    jsonb := '[]'::jsonb;
begin
  if new.estado is distinct from 'finalizada' or new.resultado is distinct from 'aprobado' then return new; end if;
  if tg_op = 'UPDATE' and old.estado = 'finalizada' and old.resultado = 'aprobado' then return new; end if;
  if new.anulada_en is not null or new.orden_id is null then return new; end if;

  select id, sap_abs_entry, sap_doc_num, item_code, sap_warehouse, origen
    into o from ordenes where id::text = new.orden_id;
  if not found or o.origen is distinct from 'sap' or o.sap_abs_entry is null or o.item_code is null then return new; end if;

  -- Lote de la parte activa que fue a este trafo: ficha -> tarea de Montaje PO
  -- -> tarea de Montaje PA que la originó (puente v2.13).
  if new.tarea_origen_id is not null then
    select t.origen_tarea_id into v_po_orig from tareas t where t.id::text = new.tarea_origen_id;
    if v_po_orig is not null then
      select t.componente_codigo, nullif(btrim(t.lote_producido), '')
        into v_pa_item, v_pa_lote from tareas t where t.id = v_po_orig;
      if v_pa_item is not null and v_pa_lote is not null then
        v_lotes := jsonb_build_array(jsonb_build_object('itemCode', v_pa_item, 'lote', v_pa_lote));
      end if;
    end if;
  end if;

  insert into sap_movimientos
    (tipo, origen_tipo, origen_id, orden_id, doc_entry, doc_num, item_code, cantidad, almacen,
     serie, lotes_componentes, fecha_doc, estado)
  values
    ('recibo', 'laboratorio', new.id, o.id, o.sap_abs_entry, o.sap_doc_num, o.item_code,
     1, o.sap_warehouse, nullif(btrim(new.nro_serie), ''), v_lotes,
     (coalesce(new.finalizada_en, now()) at time zone 'America/Argentina/Buenos_Aires')::date,
     'pendiente')
  on conflict (tipo, origen_tipo, origen_id) do nothing;
  return new;
exception when others then
  raise warning 'sap_mov_desde_laboratorio (ficha %): %', new.id, sqlerrm;
  return new;
end $$;

drop trigger if exists trg_sap_mov_laboratorio on laboratorio;
create trigger trg_sap_mov_laboratorio
  after insert or update of estado, resultado on laboratorio
  for each row execute function sap_mov_desde_laboratorio();

-- ------------------------------------------------------------
-- 5) Funciones del WORKER (solo service_role, vía Edge Function sap-movimientos)
-- ------------------------------------------------------------

-- Toma hasta p_limite movimientos listos y los marca "enviando" por 10 minutos.
-- Si un worker se corta a mitad, el movimiento vuelve solo al vencer el plazo
-- (con intentos > 1: el worker verifica en SAP antes de volver a mandarlo).
create or replace function sap_mov_tomar(p_limite int default 5, p_worker text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare res jsonb;
begin
  with elegidos as (
    select id from sap_movimientos
    where (estado = 'pendiente' and proximo_intento <= now())
       or (estado = 'enviando' and bloqueado_hasta < now())
    order by creado_en
    limit greatest(1, least(coalesce(p_limite, 5), 50))
    for update skip locked
  ), marcados as (
    update sap_movimientos m set
      estado = 'enviando', intentos = m.intentos + 1,
      bloqueado_hasta = now() + interval '10 minutes',
      worker = p_worker, enviado_en = now(), actualizado_en = now()
    from elegidos e
    where m.id = e.id
    returning m.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', k.id, 'origenTipo', k.origen_tipo, 'origenId', k.origen_id,
    'docEntry', k.doc_entry, 'docNum', k.doc_num, 'itemCode', k.item_code,
    'cantidad', k.cantidad, 'almacen', k.almacen, 'lote', k.lote, 'manejaLote', k.maneja_lote,
    'serie', k.serie, 'lotesComponentes', k.lotes_componentes, 'fechaDoc', k.fecha_doc,
    'intentos', k.intentos, 'emisiones', coalesce(k.emisiones, '[]'::jsonb),
    -- Componentes de la receta que manejan lote: una emisión manual de estos
    -- sin lote conocido no se puede hacer.
    'componentesConLote', (
      select coalesce(jsonb_agg(distinct b.child_code), '[]'::jsonb)
      from sap_articulo_bom b join sap_articulos a on a.item_code = b.child_code
      where b.parent_code = k.item_code and b.activo and a.maneja_lote)
  ) order by k.creado_en), '[]'::jsonb)
  into res from marcados k;
  return res;
end $$;

-- Resultado de un movimiento. Solo lo acepta si sigue "enviando" (lo tomó un worker).
--   { id, resultado: 'ok'|'reintentar'|'error'|'incierto', sapDocEntry, sapDocNum,
--     emisiones, errorCodigo, errorMensaje }
create or replace function sap_mov_resultado(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid := (p->>'id')::uuid;
  v_res text := p->>'resultado';
  n     int;
begin
  if v_res not in ('ok', 'reintentar', 'error', 'incierto') then
    return jsonb_build_object('ok', false, 'error', 'resultado inválido');
  end if;
  update sap_movimientos m set
    estado          = case v_res when 'reintentar' then 'pendiente' else v_res end,
    sap_doc_entry   = case when v_res = 'ok' then nullif(p->>'sapDocEntry', '')::int else m.sap_doc_entry end,
    sap_doc_num     = case when v_res = 'ok' then nullif(p->>'sapDocNum', '')::int else m.sap_doc_num end,
    emisiones       = coalesce(p->'emisiones', m.emisiones),
    error_codigo    = case when v_res = 'ok' then null else left(p->>'errorCodigo', 50) end,
    error_mensaje   = case when v_res = 'ok' then null else left(p->>'errorMensaje', 1000) end,
    -- Reintento técnico: espera creciente (1, 2, 4... minutos, máximo 1 hora).
    proximo_intento = case when v_res = 'reintentar'
                        then now() + least(interval '1 minute' * power(2, least(m.intentos, 6)), interval '60 minutes')
                        else m.proximo_intento end,
    bloqueado_hasta = null,
    confirmado_en   = case when v_res = 'ok' then now() else m.confirmado_en end,
    actualizado_en  = now()
  where m.id = v_id and m.estado = 'enviando';
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n = 1);
end $$;

revoke all     on function sap_mov_tomar(int, text)  from public, anon, authenticated;
revoke all     on function sap_mov_resultado(jsonb)  from public, anon, authenticated;
grant  execute on function sap_mov_tomar(int, text)  to service_role;
grant  execute on function sap_mov_resultado(jsonb)  to service_role;

-- ------------------------------------------------------------
-- 6) Acciones de PLANIFICACIÓN / LOGÍSTICA desde la PWA
-- ------------------------------------------------------------

-- Reintentar un movimiento con error, bloqueado o incierto. Antes refresca
-- lote y cantidad desde la tarea (por si se corrigieron).
create or replace function sap_mov_reintentar(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not (coalesce(app_rol(), '') in ('planificador', 'logistica') or app_es_super_admin()) then
    raise exception 'Sin permiso para reintentar envíos a SAP';
  end if;
  update sap_movimientos m set
    lote     = coalesce(nullif(btrim(t.lote_producido), ''), m.lote),
    cantidad = coalesce(t.cantidad, m.cantidad)
  from tareas t
  where m.id = p_id and m.origen_tipo = 'tarea' and t.id::text = m.origen_id
    and m.estado in ('bloqueado', 'error', 'incierto');

  update sap_movimientos set
    estado          = case when maneja_lote and lote is null then 'bloqueado' else 'pendiente' end,
    error_codigo    = null,
    error_mensaje   = case when maneja_lote and lote is null
                        then 'El artículo maneja lote en SAP y la tarea no tiene lote cargado.' end,
    proximo_intento = now(),
    actualizado_en  = now()
  where id = p_id and estado in ('bloqueado', 'error', 'incierto');
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n = 1);
end $$;

-- Descartar: ya se resolvió a mano en SAP, o no corresponde mandarlo.
create or replace function sap_mov_descartar(p_id uuid, p_motivo text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not (coalesce(app_rol(), '') in ('planificador', 'logistica') or app_es_super_admin()) then
    raise exception 'Sin permiso para descartar envíos a SAP';
  end if;
  if nullif(btrim(p_motivo), '') is null then
    raise exception 'Indicá el motivo del descarte';
  end if;
  update sap_movimientos set
    estado = 'descartado', error_mensaje = left(btrim(p_motivo), 500),
    descartado_por = coalesce(auth.jwt() ->> 'email', 'desconocido'), actualizado_en = now()
  where id = p_id and estado in ('pendiente', 'bloqueado', 'error', 'incierto');
  get diagnostics n = row_count;
  return jsonb_build_object('ok', n = 1);
end $$;

revoke all     on function sap_mov_reintentar(uuid)       from public, anon;
revoke all     on function sap_mov_descartar(uuid, text)  from public, anon;
grant  execute on function sap_mov_reintentar(uuid)       to authenticated;
grant  execute on function sap_mov_descartar(uuid, text)  to authenticated;

-- Funciones de los disparadores: nadie las llama directo.
revoke all on function sap_mov_desde_tarea()        from public, anon, authenticated;
revoke all on function sap_mov_desde_laboratorio()  from public, anon, authenticated;

-- ------------------------------------------------------------
-- VERIFICACIÓN
-- ------------------------------------------------------------
-- a) Estado de la cola:
-- select estado, count(*) from sap_movimientos group by 1;
--
-- b) Los últimos movimientos:
-- select creado_en, origen_tipo, doc_num, item_code, cantidad, lote, serie, estado, sap_doc_num, error_mensaje
-- from sap_movimientos order by creado_en desc limit 20;
--
-- c) Las tareas ya finalizadas ANTES de este SQL no generan recibo (el
--    disparador mira la transición a "finalizada"). Es a propósito: no se
--    manda de golpe a SAP la producción histórica de prueba.
