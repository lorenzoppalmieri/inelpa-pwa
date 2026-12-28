-- ============================================================
-- v2.95 — LA EMISIÓN SALE CUANDO LOGÍSTICA TOCA "ENTREGADO"
--
-- Decisión de Lorenzo (28/12/2026): el material se descuenta en SAP al salir del
-- pañol, no al cerrar la tarea. Cada componente con lote genera su PROPIO
-- movimiento (tipo 'emision'), separado del recibo del operario:
--   · se encola al entregar, o si el lote se carga después de entregar;
--   · respaldo: si la tarea se finalizó sin marcar la entrega, sale igual;
--   · el recibo espera a que las emisiones estén hechas y se destraba solo;
--   · una pieza con defecto descuenta igual el material que gastó.
--
-- SEGURO CONTRA DOBLE EMISIÓN: un movimiento por tarea y artículo (único), lo ya
-- emitido no se puede editar, y lo que emitió el circuito anterior (junto con el
-- recibo) queda marcado como hecho.
--
-- Idempotente. Requiere v2.93. Incluye el permiso de la v2.94.
-- ORDEN: 1) este SQL, 2) push, 3) worker (instalar-tarea.ps1). Hasta el paso 3
-- las emisiones se juntan en la cola: el worker viejo no las recibe.
-- ============================================================
begin;

-- 1) La cola admite emisiones
alter table sap_movimientos drop constraint if exists sap_movimientos_tipo_check;
alter table sap_movimientos add  constraint sap_movimientos_tipo_check check (tipo in ('recibo', 'emision'));
alter table sap_movimientos drop constraint if exists sap_movimientos_origen_tipo_check;
alter table sap_movimientos add  constraint sap_movimientos_origen_tipo_check check (origen_tipo in ('tarea', 'laboratorio', 'lotes'));

-- 2) En qué quedó cada emisión (lo escribe la base; la PWA lo muestra)
alter table lotes_consumo add column if not exists sap_estado  text;
alter table lotes_consumo add column if not exists sap_doc_num int;
alter table lotes_consumo add column if not exists sap_mensaje text;

drop policy if exists wr_lotes_consumo on lotes_consumo;
create policy wr_lotes_consumo on lotes_consumo for all to authenticated
  using      ((select app_rol()) in ('logistica', 'planificador'))
  with check ((select app_rol()) in ('logistica', 'planificador'));

-- 3) Encolar las emisiones de una tarea
create or replace function sap_emision_encolar(p_tarea uuid) returns void
language plpgsql security definer set search_path = public as $$
declare t record; c record; v_cant numeric;
begin
  select ta.id, ta.estado::text as estado, coalesce(ta.es_prototipo, false) as proto,
         o.id as orden_id, o.sap_abs_entry, o.sap_doc_num, o.origen
    into t from tareas ta join ordenes o on o.id = ta.orden_id where ta.id = p_tarea;
  if not found or t.origen is distinct from 'sap' or t.sap_abs_entry is null or t.proto then return; end if;
  if t.estado <> 'finalizada'
     and not exists (select 1 from preparaciones_material p where p.id = p_tarea and p.estado = 'entregado') then return; end if;

  for c in select * from lotes_consumo where tarea_id = p_tarea and coalesce(sap_estado, '') not in ('ok', 'descartado') loop
    select round(sum((l->>'cantidad')::numeric), 3) into v_cant from jsonb_array_elements(c.lotes) l;
    if coalesce(v_cant, 0) <= 0 then
      update sap_movimientos set estado = 'bloqueado', error_codigo = null, error_mensaje = 'Se borró el lote. Cargarlo de nuevo.', actualizado_en = now()
       where tipo = 'emision' and origen_tipo = 'lotes' and origen_id = c.id and estado in ('pendiente', 'error');
      continue;
    end if;
    insert into sap_movimientos as m
      (tipo, origen_tipo, origen_id, orden_id, doc_entry, doc_num, item_code, cantidad, lote, lotes_componentes, fecha_doc, estado)
    values
      ('emision', 'lotes', c.id, t.orden_id, t.sap_abs_entry, t.sap_doc_num, c.item_code, v_cant,
       (select string_agg(l->>'lote', ', ') from jsonb_array_elements(c.lotes) l), c.lotes,
       (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'pendiente')
    on conflict (tipo, origen_tipo, origen_id) do update set
      cantidad = excluded.cantidad, lote = excluded.lote, lotes_componentes = excluded.lotes_componentes,
      estado = 'pendiente', error_codigo = null, error_mensaje = null, proximo_intento = now(), actualizado_en = now()
    where m.estado in ('pendiente', 'error', 'bloqueado');
  end loop;
end $$;

-- 4) Cuándo se encolan. Ninguno puede impedir que se guarde lo que hizo la persona.
create or replace function lotes_consumo_proteger() returns trigger
language plpgsql set search_path = public as $$
begin
  -- Ya está (o puede estar) en SAP: el lote no se cambia desde la PWA.
  if old.sap_estado in ('ok', 'enviando', 'incierto', 'descartado') then new.lotes := old.lotes; end if;
  return new;
end $$;
drop trigger if exists trg_lotes_consumo_proteger on lotes_consumo;
create trigger trg_lotes_consumo_proteger before update of lotes on lotes_consumo
  for each row execute function lotes_consumo_proteger();

create or replace function lotes_consumo_emitir() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform sap_emision_encolar(new.tarea_id);
  return new;
exception when others then
  raise warning 'lotes_consumo_emitir (%): %', new.id, sqlerrm; return new;
end $$;
drop trigger if exists trg_lotes_consumo_destrabar on lotes_consumo;   -- v2.93
drop trigger if exists trg_lotes_consumo_emitir on lotes_consumo;
create trigger trg_lotes_consumo_emitir after insert or update of lotes on lotes_consumo
  for each row execute function lotes_consumo_emitir();

create or replace function preparacion_emitir() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if tg_op = 'DELETE' then v_id := old.id; else v_id := new.id; end if;
  if tg_op <> 'DELETE' then
    if new.estado = 'entregado' then
      perform sap_emision_encolar(v_id);
      return null;
    end if;
  end if;
  if not exists (select 1 from tareas t where t.id = v_id and t.estado::text = 'finalizada') then
    -- Se deshizo la entrega y todavía no salió a SAP: no se manda.
    update sap_movimientos m set estado = 'bloqueado', error_codigo = null, error_mensaje = 'Entrega deshecha. Sale al volver a entregar.', actualizado_en = now()
      from lotes_consumo c
     where c.tarea_id = v_id and m.tipo = 'emision' and m.origen_tipo = 'lotes' and m.origen_id = c.id and m.estado in ('pendiente', 'error');
  end if;
  return null;
exception when others then
  raise warning 'preparacion_emitir (%): %', v_id, sqlerrm; return null;
end $$;
drop trigger if exists trg_preparacion_emitir on preparaciones_material;
create trigger trg_preparacion_emitir after insert or update of estado or delete on preparaciones_material
  for each row execute function preparacion_emitir();

create or replace function tarea_fin_emitir() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.estado::text = 'finalizada' and old.estado::text is distinct from 'finalizada' then
    perform sap_emision_encolar(new.id);
  end if;
  return null;
exception when others then
  raise warning 'tarea_fin_emitir (%): %', new.id, sqlerrm; return null;
end $$;
drop trigger if exists trg_tarea_fin_emitir on tareas;
create trigger trg_tarea_fin_emitir after update of estado on tareas
  for each row execute function tarea_fin_emitir();

-- 5) Cuando cambia un movimiento: reflejarlo en la PWA y destrabar lo que esperaba
create or replace function sap_mov_propagar() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_tarea uuid; v_antes text;
begin
  if tg_op = 'UPDATE' then v_antes := old.estado; end if;
  if new.tipo = 'emision' then
    update lotes_consumo set sap_estado = new.estado, sap_doc_num = new.sap_doc_num, sap_mensaje = new.error_mensaje
     where id = new.origen_id returning tarea_id into v_tarea;
    if new.estado in ('ok', 'descartado') and v_tarea is not null then
      update sap_movimientos m set estado = 'pendiente', proximo_intento = now(), actualizado_en = now()
       where m.tipo = 'recibo' and m.estado = 'error' and m.error_codigo = 'FALTA_LOTE_COMP'
         and ((m.origen_tipo = 'tarea' and m.origen_id = v_tarea::text)
           or (m.origen_tipo = 'laboratorio' and exists (
                 select 1 from laboratorio l where l.id::text = m.origen_id and l.tarea_origen_id::text = v_tarea::text)));
    end if;
  elsif new.estado = 'ok' and v_antes is distinct from 'ok' then
    -- Entró el recibo de una pieza: se reintentan las emisiones que la esperaban.
    update sap_movimientos m set estado = 'pendiente', proximo_intento = now(), actualizado_en = now()
     where m.tipo = 'emision' and m.estado = 'error' and m.item_code = new.item_code;
  end if;
  return null;
exception when others then
  raise warning 'sap_mov_propagar (%): %', new.id, sqlerrm; return null;
end $$;
drop trigger if exists trg_sap_mov_propagar on sap_movimientos;
create trigger trg_sap_mov_propagar after insert or update of estado on sap_movimientos
  for each row execute function sap_mov_propagar();

-- 6) Tomar trabajo. Se borra la versión de 2 parámetros para que no queden dos.
drop function if exists sap_mov_tomar(int, text);
create or replace function sap_mov_tomar(p_limite int default 5, p_worker text default null, p_emisiones boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare res jsonb;
begin
  with elegidos as (
    select id from sap_movimientos
    where ((estado = 'pendiente' and proximo_intento <= now())
        or (estado = 'enviando' and bloqueado_hasta < now()))
      -- Un worker anterior a la v2.95 no sabe de emisiones: haría un RECIBO. No se las da.
      and (tipo = 'recibo' or p_emisiones)
    order by (tipo = 'emision') desc, creado_en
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
    'id', k.id, 'tipo', k.tipo, 'origenTipo', k.origen_tipo, 'origenId', k.origen_id,
    'docEntry', k.doc_entry, 'docNum', k.doc_num, 'itemCode', k.item_code,
    'cantidad', k.cantidad, 'almacen', k.almacen, 'lote', k.lote, 'manejaLote', k.maneja_lote,
    'serie', k.serie, 'fechaDoc', k.fecha_doc,
    'intentos', k.intentos, 'emisiones', coalesce(k.emisiones, '[]'::jsonb),
    'lotesComponentes', case when k.tipo = 'emision' then k.lotes_componentes else '[]'::jsonb end,
    -- Lo que Logística ya emitió para esta tarea: el recibo no lo espera ni lo repite.
    'emitidos', case when k.tipo = 'emision' then '[]'::jsonb else coalesce((
      select jsonb_agg(c.item_code) from lotes_consumo c
      where c.sap_estado in ('ok', 'descartado')
        and c.tarea_id::text = case when k.origen_tipo = 'tarea' then k.origen_id
              else (select f.tarea_origen_id::text from laboratorio f where f.id::text = k.origen_id) end), '[]'::jsonb) end,
    'componentesConLote', (
      select coalesce(jsonb_agg(distinct b.child_code), '[]'::jsonb)
      from sap_articulo_bom b join sap_articulos a on a.item_code = b.child_code
      where b.parent_code = k.item_code and b.activo and a.maneja_lote)
  ) order by (k.tipo = 'emision') desc, k.creado_en), '[]'::jsonb)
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

revoke all     on function sap_mov_tomar(int, text, boolean) from public, anon, authenticated;
revoke all     on function sap_emision_encolar(uuid)         from public, anon, authenticated;
grant  execute on function sap_mov_tomar(int, text, boolean) to service_role;

-- 7) Lo cargado con el circuito anterior
--    a) si ya se emitió junto con el recibo, queda hecho;
update lotes_consumo c set sap_estado = 'ok', sap_doc_num = (e->>'docNum')::int
from sap_movimientos m cross join lateral jsonb_array_elements(case when jsonb_typeof(m.emisiones) = 'array' then m.emisiones else '[]'::jsonb end) e
where m.tipo = 'recibo' and e->>'itemCode' = c.item_code and e->>'docNum' is not null and c.sap_estado is null
  and (m.origen_id = c.tarea_id::text
    or exists (select 1 from laboratorio l where l.id::text = m.origen_id and l.tarea_origen_id::text = c.tarea_id::text));
--    b) el resto de lo entregado o terminado, a la cola.
do $$ declare r record; begin
  for r in select distinct tarea_id from lotes_consumo loop perform sap_emision_encolar(r.tarea_id); end loop;
end $$;

commit;

-- VERIFICACIÓN
-- select tipo, estado, count(*) from sap_movimientos group by 1, 2 order by 1, 2;
