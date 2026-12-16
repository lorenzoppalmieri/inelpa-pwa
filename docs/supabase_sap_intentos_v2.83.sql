-- ============================================================
-- v2.83 — ENVÍOS A SAP: REGISTRO DE CADA INTENTO + LATIDO DEL WORKER
--
-- Contexto (16/12/2026, INELPA-TEST): las tareas finalizadas SÍ entraban a la
-- cola (sap_movimientos), pero nada llegaba a SAP porque el worker
-- (sap-worker/) nunca se había puesto a correr: 5 recibos en "pendiente" con
-- intentos = 0 y sin worker asignado. Desde la PWA no había forma de verlo.
--
-- Qué agrega:
--   1) sap_mov_intentos: cada llamada al Service Layer de cada intento, con el
--      cuerpo enviado (payload) y la respuesta exacta de SAP (DocEntry/DocNum o
--      el error). Nunca guarda el /Login (lleva la clave).
--   2) sap_worker_estado: "latido" del worker. Se actualiza cada vez que pide
--      trabajo (cada 30 s). La PWA avisa si hace rato que no aparece.
--   3) sap_mov_tomar: registra el latido.
--   4) sap_mov_resultado: guarda la traza del intento.
--
-- Idempotente. Requiere v2.73. ORDEN: correr ANTES de arrancar el worker nuevo
-- (si el worker manda la traza a una base sin este SQL, se ignora sin error).
-- No toca la bajada de OF desde SAP, la asignación, cronómetros ni KPIs.
-- ============================================================

-- 1) Intentos
create table if not exists sap_mov_intentos (
  id             bigint generated always as identity primary key,
  movimiento_id  uuid not null references sap_movimientos (id) on delete cascade,
  intento        int,                 -- sap_movimientos.intentos en ese momento
  worker         text,
  orden          int  not null,       -- orden de la llamada dentro del intento
  metodo         text not null,       -- GET / POST
  ruta           text not null,       -- /InventoryGenEntries, /ProductionOrders(612)...
  payload        jsonb,               -- cuerpo enviado (null en un GET)
  http_status    int,                 -- 0 = sin respuesta (red)
  respuesta      jsonb,               -- respuesta de SAP (recortada si es enorme)
  ms             int,
  creado_en      timestamptz not null default now()
);
create index if not exists idx_sap_mov_intentos_mov on sap_mov_intentos (movimiento_id, id);
comment on table sap_mov_intentos is
  'v2.83: cada llamada al Service Layer por movimiento: payload enviado y respuesta exacta de SAP. Sin el /Login.';

alter table sap_mov_intentos enable row level security;
drop policy if exists sel_sap_mov_intentos on sap_mov_intentos;
create policy sel_sap_mov_intentos on sap_mov_intentos for select to authenticated using (true);
revoke all on sap_mov_intentos from anon;
revoke insert, update, delete on sap_mov_intentos from authenticated;

-- 2) Latido del worker
create table if not exists sap_worker_estado (
  worker           text primary key,
  ultimo_contacto  timestamptz not null default now(),
  ultimos_tomados  int not null default 0
);
comment on table sap_worker_estado is
  'v2.83: último contacto de cada worker de SAP. Si no aparece hace minutos, los movimientos se acumulan en la cola.';
alter table sap_worker_estado enable row level security;
drop policy if exists sel_sap_worker_estado on sap_worker_estado;
create policy sel_sap_worker_estado on sap_worker_estado for select to authenticated using (true);
revoke all on sap_worker_estado from anon;
revoke insert, update, delete on sap_worker_estado from authenticated;

-- 3) Tomar trabajo (igual que v2.73) + latido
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
    'componentesConLote', (
      select coalesce(jsonb_agg(distinct b.child_code), '[]'::jsonb)
      from sap_articulo_bom b join sap_articulos a on a.item_code = b.child_code
      where b.parent_code = k.item_code and b.activo and a.maneja_lote)
  ) order by k.creado_en), '[]'::jsonb)
  into res from marcados k;

  -- v2.83: latido. Un fallo acá nunca frena la entrega de trabajo.
  begin
    insert into sap_worker_estado as w (worker, ultimo_contacto, ultimos_tomados)
    values (coalesce(nullif(btrim(p_worker), ''), 'sin-nombre'), now(), jsonb_array_length(res))
    on conflict (worker) do update set ultimo_contacto = now(), ultimos_tomados = excluded.ultimos_tomados;
  exception when others then
    raise warning 'sap_mov_tomar (latido): %', sqlerrm;
  end;
  return res;
end $$;

-- 4) Resultado (igual que v2.73) + traza del intento
--   p.traza = [{ metodo, ruta, payload, status, respuesta, ms }, ...]
create or replace function sap_mov_resultado(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid := (p->>'id')::uuid;
  v_res text := p->>'resultado';
  v_int int;
  v_wrk text;
  n     int;
begin
  if v_res not in ('ok', 'reintentar', 'error', 'incierto') then
    return jsonb_build_object('ok', false, 'error', 'resultado inválido');
  end if;

  select intentos, worker into v_int, v_wrk from sap_movimientos where id = v_id;

  update sap_movimientos m set
    estado          = case v_res when 'reintentar' then 'pendiente' else v_res end,
    sap_doc_entry   = case when v_res = 'ok' then nullif(p->>'sapDocEntry', '')::int else m.sap_doc_entry end,
    sap_doc_num     = case when v_res = 'ok' then nullif(p->>'sapDocNum', '')::int else m.sap_doc_num end,
    emisiones       = coalesce(p->'emisiones', m.emisiones),
    error_codigo    = case when v_res = 'ok' then null else left(p->>'errorCodigo', 50) end,
    error_mensaje   = case when v_res = 'ok' then null else left(p->>'errorMensaje', 1000) end,
    proximo_intento = case when v_res = 'reintentar'
                        then now() + least(interval '1 minute' * power(2, least(m.intentos, 6)), interval '60 minutes')
                        else m.proximo_intento end,
    bloqueado_hasta = null,
    confirmado_en   = case when v_res = 'ok' then now() else m.confirmado_en end,
    actualizado_en  = now()
  where m.id = v_id and m.estado = 'enviando';
  get diagnostics n = row_count;

  -- v2.83: traza. Se guarda aunque el resultado llegue tarde (sirve para auditar).
  if jsonb_typeof(p->'traza') = 'array' and exists (select 1 from sap_movimientos where id = v_id) then
    begin
      insert into sap_mov_intentos (movimiento_id, intento, worker, orden, metodo, ruta, payload, http_status, respuesta, ms)
      select v_id, v_int, v_wrk, t.ord::int,
             left(coalesce(t.e->>'metodo', '?'), 10),
             left(coalesce(t.e->>'ruta', '?'), 300),
             case when length((t.e->'payload')::text) <= 20000 then t.e->'payload'
                  else jsonb_build_object('recortado', left((t.e->'payload')::text, 20000)) end,
             nullif(t.e->>'status', '')::int,
             case when length((t.e->'respuesta')::text) <= 20000 then t.e->'respuesta'
                  else jsonb_build_object('recortado', left((t.e->'respuesta')::text, 20000)) end,
             nullif(t.e->>'ms', '')::int
      from jsonb_array_elements(p->'traza') with ordinality as t(e, ord)
      where t.ord <= 30
        and coalesce(t.e->>'ruta', '') !~* '^/?log(in|out)';   -- nunca el /Login (lleva la clave)
    exception when others then
      raise warning 'sap_mov_resultado (traza de %): %', v_id, sqlerrm;
    end;
  end if;

  return jsonb_build_object('ok', n = 1);
end $$;

revoke all     on function sap_mov_tomar(int, text)  from public, anon, authenticated;
revoke all     on function sap_mov_resultado(jsonb)  from public, anon, authenticated;
grant  execute on function sap_mov_tomar(int, text)  to service_role;
grant  execute on function sap_mov_resultado(jsonb)  to service_role;


-- 5) VERIFICACIÓN (solo lectura)
-- select to_regclass('public.sap_mov_intentos'), to_regclass('public.sap_worker_estado');
-- Con el worker corriendo, en menos de un minuto:
-- select worker, ultimo_contacto from sap_worker_estado;
-- Después de procesar la cola:
-- select m.doc_num, m.item_code, m.estado, i.metodo, i.ruta, i.http_status, i.respuesta
--   from sap_mov_intentos i join sap_movimientos m on m.id = i.movimiento_id
--  order by i.id desc limit 20;
