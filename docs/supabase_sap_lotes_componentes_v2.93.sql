-- ============================================================
-- v2.93 — LOTES DE LOS COMPONENTES MANUALES, CARGADOS EN LA PWA
--
-- Decisión de Lorenzo (28/12/2026, reemplaza la del 17/12 "los emitimos en SAP"):
--   · insumos          -> el lote lo carga LOGÍSTICA al preparar la entrega;
--   · semielaborados   -> el lote lo carga el OPERARIO antes de finalizar.
-- Con eso el worker hace la emisión (InventoryGenExits) y después el recibo.
--
-- 1) sap_of_componentes: qué componentes de cada OF son manuales Y llevan lote.
--    Lo lee el WORKER directo de SAP, porque las recetas que llegan por el
--    endpoint casi no traen el método de emisión (28/12: 984 de 1.201 líneas
--    vigentes sin dato) y a muchos insumos les falta el "maneja lote".
-- 2) lotes_consumo: los lotes cargados, uno o más por tarea y artículo.
-- 3) sap_mov_tomar: le pasa esos lotes al worker, siempre los más nuevos.
-- 4) Al cargar un lote, el recibo frenado por falta de lote vuelve solo a la cola.
--
-- Idempotente. Requiere v2.73 y v2.83. ORDEN: 1) este SQL, 2) push (Edge
-- Function + PWA), 3) actualizar el worker con instalar-tarea.ps1.
-- ============================================================

-- 1) Componentes manuales con lote, por OF
create table if not exists sap_of_componentes (
  id        text primary key,                  -- DocEntry de la OF, como texto
  orden_id  uuid references ordenes (id) on delete cascade,
  lineas    jsonb not null default '[]'::jsonb, -- [{linea,itemCode,nombre,porUnidad,uom,almacen,semi}]
  leido_en  timestamptz not null default now()
);
comment on table sap_of_componentes is
  'v2.93: componentes de emisión manual con lote, pendientes de emitir, de cada OF. Los lee el worker de SAP. semi = tiene receta propia (el lote lo carga el operario).';
alter table sap_of_componentes enable row level security;
drop policy if exists sel_sap_of_comp on sap_of_componentes;
create policy sel_sap_of_comp on sap_of_componentes for select to authenticated using (true);
revoke all on sap_of_componentes from anon;
revoke insert, update, delete on sap_of_componentes from authenticated;

-- 2) Lotes consumidos
create table if not exists lotes_consumo (
  id             text primary key,             -- tarea_id|item_code (reintentar no duplica)
  tarea_id       uuid not null references tareas (id) on delete cascade,
  item_code      text not null,
  lotes          jsonb not null default '[]'::jsonb,  -- [{lote, cantidad}]
  cargado_por    text,
  actualizado_en timestamptz not null default now(),
  constraint lotes_consumo_lista check (jsonb_typeof(lotes) = 'array')
);
create index if not exists idx_lotes_consumo_tarea on lotes_consumo (tarea_id);
create index if not exists idx_lotes_consumo_item  on lotes_consumo (item_code, actualizado_en desc);
comment on table lotes_consumo is
  'v2.93: lote y cantidad de cada componente manual consumido por una tarea. Insumos: logística. Semielaborados: operario.';
alter table lotes_consumo enable row level security;
drop policy if exists sel_lotes_consumo on lotes_consumo;
create policy sel_lotes_consumo on lotes_consumo for select to authenticated using (true);
drop policy if exists wr_lotes_consumo on lotes_consumo;
create policy wr_lotes_consumo on lotes_consumo for all to authenticated
  using      ((select app_rol()) in ('operario', 'encargado', 'logistica', 'planificador'))
  with check ((select app_rol()) in ('operario', 'encargado', 'logistica', 'planificador'));
revoke all on lotes_consumo from anon;

alter table lotes_consumo replica identity full;
do $$
declare t text;
begin
  foreach t in array array['sap_of_componentes', 'lotes_consumo'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
      execute format('alter publication supabase_realtime add table %I', t);
    end if;
  end loop;
end $$;

-- 3) Qué OF tiene que leer el worker: con trabajo abierto (se relee cada hora) o
--    con un recibo frenado por falta de lote.
create or replace function sap_ofs_a_leer(p_limite int default 10)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('docEntry', x.sap_abs_entry, 'docNum', x.sap_doc_num)), '[]'::jsonb)
  from (
    select o.sap_abs_entry, o.sap_doc_num
    from ordenes o
    left join sap_of_componentes c on c.id = o.sap_abs_entry::text
    where o.origen = 'sap' and o.sap_abs_entry is not null
      and (c.id is null or c.leido_en < now() - interval '60 minutes')
      and (exists (select 1 from tareas t where t.orden_id = o.id and t.estado <> 'finalizada'
                     and coalesce(t.tipo, 'fabricacion') = 'fabricacion')
        or exists (select 1 from sap_movimientos m where m.orden_id = o.id
                     and m.estado = 'error' and m.error_codigo = 'FALTA_LOTE_COMP'))
    order by c.leido_en nulls first
    limit greatest(1, least(coalesce(p_limite, 10), 50))
  ) x;
$$;

create or replace function sap_of_componentes_guardar(p_doc_entry int, p_lineas jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_orden uuid; v_lineas jsonb;
begin
  select id into v_orden from ordenes where sap_abs_entry = p_doc_entry;
  if v_orden is null then return jsonb_build_object('ok', false, 'error', 'OF desconocida'); end if;
  select coalesce(jsonb_agg(l || jsonb_build_object('semi',
           exists (select 1 from sap_articulo_bom b where b.parent_code = l->>'itemCode' and b.activo))
         order by ord), '[]'::jsonb)
    into v_lineas
    from jsonb_array_elements(coalesce(p_lineas, '[]'::jsonb)) with ordinality as x(l, ord);
  insert into sap_of_componentes as c (id, orden_id, lineas, leido_en)
  values (p_doc_entry::text, v_orden, v_lineas, now())
  on conflict (id) do update set lineas = excluded.lineas, orden_id = excluded.orden_id, leido_en = now();
  return jsonb_build_object('ok', true);
end $$;

-- 4) Lotes para sugerir: los de las piezas terminadas en la PWA y los últimos
--    usados de ese material. (El operario de AT no ve las tareas de BT por RLS:
--    por eso es una función. Devuelve solo números de lote.)
create or replace function lotes_sugeridos(p_item text)
returns table (lote text)
language sql stable security definer set search_path = public as $$
  select x.lote from (
    select btrim(t.lote_producido) as lote, max(t.fin_real) as f
      from tareas t
     where t.componente_codigo = p_item and t.estado = 'finalizada'
       and t.calidad_ok is distinct from false and nullif(btrim(t.lote_producido), '') is not null
       and t.fin_real > now() - interval '120 days'
     group by 1
    union all
    select l->>'lote', max(c.actualizado_en)
      from lotes_consumo c cross join lateral jsonb_array_elements(c.lotes) l
     where c.item_code = p_item and c.actualizado_en > now() - interval '120 days'
     group by 1
  ) x
  where x.lote is not null
  group by x.lote order by max(x.f) desc limit 20;
$$;
revoke all     on function lotes_sugeridos(text) from public, anon;
grant  execute on function lotes_sugeridos(text) to authenticated;

-- 5) Cargar un lote destraba el recibo que lo esperaba
create or replace function lotes_consumo_destrabar() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update sap_movimientos m set estado = 'pendiente', proximo_intento = now(), actualizado_en = now()
  where m.estado = 'error' and m.error_codigo = 'FALTA_LOTE_COMP'
    and ((m.origen_tipo = 'tarea' and m.origen_id = new.tarea_id::text)
      or (m.origen_tipo = 'laboratorio' and exists (
            select 1 from laboratorio l where l.id::text = m.origen_id and l.tarea_origen_id::text = new.tarea_id::text)));
  return new;
exception when others then
  raise warning 'lotes_consumo_destrabar (%): %', new.id, sqlerrm;
  return new;
end $$;
drop trigger if exists trg_lotes_consumo_destrabar on lotes_consumo;
create trigger trg_lotes_consumo_destrabar after insert or update on lotes_consumo
  for each row execute function lotes_consumo_destrabar();

-- 6) Tomar trabajo (igual que v2.83) + lotes cargados en la PWA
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
    'serie', k.serie, 'fechaDoc', k.fecha_doc,
    'intentos', k.intentos, 'emisiones', coalesce(k.emisiones, '[]'::jsonb),
    -- v2.93: los de la ficha de laboratorio + los cargados en la tarea.
    'lotesComponentes', coalesce(k.lotes_componentes, '[]'::jsonb) || coalesce((
      select jsonb_agg(jsonb_build_object('itemCode', c.item_code, 'lote', l->>'lote', 'cantidad', (l->>'cantidad')::numeric))
      from lotes_consumo c cross join lateral jsonb_array_elements(c.lotes) l
      where c.tarea_id::text = case when k.origen_tipo = 'tarea' then k.origen_id
              else (select f.tarea_origen_id::text from laboratorio f where f.id::text = k.origen_id) end), '[]'::jsonb),
    'componentesConLote', (
      select coalesce(jsonb_agg(distinct b.child_code), '[]'::jsonb)
      from sap_articulo_bom b join sap_articulos a on a.item_code = b.child_code
      where b.parent_code = k.item_code and b.activo and a.maneja_lote)
  ) order by k.creado_en), '[]'::jsonb)
  into res from marcados k;

  begin
    insert into sap_worker_estado as w (worker, ultimo_contacto, ultimos_tomados)
    values (coalesce(nullif(btrim(p_worker), ''), 'sin-nombre'), now(), jsonb_array_length(res))
    on conflict (worker) do update set ultimo_contacto = now(), ultimos_tomados = excluded.ultimos_tomados;
  exception when others then
    raise warning 'sap_mov_tomar (latido): %', sqlerrm;
  end;
  return res;
end $$;

revoke all     on function sap_mov_tomar(int, text)                from public, anon, authenticated;
revoke all     on function sap_ofs_a_leer(int)                     from public, anon, authenticated;
revoke all     on function sap_of_componentes_guardar(int, jsonb)  from public, anon, authenticated;
grant  execute on function sap_mov_tomar(int, text)                to service_role;
grant  execute on function sap_ofs_a_leer(int)                     to service_role;
grant  execute on function sap_of_componentes_guardar(int, jsonb)  to service_role;

-- 7) VERIFICACIÓN (con el worker nuevo corriendo, a los 2 minutos)
-- select o.sap_doc_num, jsonb_array_length(c.lineas) as con_lote, c.leido_en
--   from sap_of_componentes c join ordenes o on o.id = c.orden_id order by c.leido_en desc limit 10;
