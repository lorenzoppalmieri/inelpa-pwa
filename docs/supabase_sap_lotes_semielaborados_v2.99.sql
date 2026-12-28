-- ============================================================
-- v2.99 — LOTE DE LOS SEMIELABORADOS: LO PONE PRODUCCIÓN, NO LOGÍSTICA
--
-- El lote de una bobina no viene de una recepción de mercadería: lo pone
-- Producción al terminarla y recién existe en SAP cuando entra su recibo.
--   1) Logística lo ELIGE de las piezas terminadas (lotes_producidos), con lo que
--      queda disponible de cada una, en vez de escribirlo.
--   2) Si el recibo de esa pieza todavía no entró, la emisión ESPERA en la cola.
--      Antes se mandaba igual, SAP la rechazaba y parecía un error de carga.
--
-- Idempotente. Requiere v2.95. No hay que tocar el worker.
-- ============================================================
begin;

-- OF cuyo recibo falta para que exista en SAP alguno de estos lotes. null = nada que esperar.
create or replace function sap_emision_espera(p_item text, p_lotes jsonb) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(r.doc_num, r.doc_entry::text) from sap_movimientos r
  where r.tipo = 'recibo' and r.item_code = p_item and r.estado not in ('ok', 'descartado')
    and r.lote in (select l->>'lote' from jsonb_array_elements(coalesce(p_lotes, '[]'::jsonb)) l)
    -- Si otro recibo del mismo lote ya entró, el lote existe.
    and not exists (select 1 from sap_movimientos k where k.tipo = 'recibo' and k.item_code = r.item_code and k.lote = r.lote and k.estado = 'ok')
  order by r.creado_en limit 1;
$$;

-- Piezas terminadas en la PWA con su lote: cuántas quedan y si ya están en SAP.
create or replace function lotes_producidos(p_item text, p_tarea uuid)
returns table (lote text, disponible numeric, nro_of text, en_sap boolean)
language sql stable security definer set search_path = public as $$
  with hechas as (
    select btrim(t.lote_producido) as lote, sum(coalesce(t.cantidad, 1)) as n, min(t.fin_real) as fin,
           string_agg(distinct o.sap_doc_num, ', ') as nro_of,
           bool_or(exists (select 1 from sap_movimientos m where m.tipo = 'recibo' and m.origen_tipo = 'tarea' and m.origen_id = t.id::text and m.estado = 'ok')) as en_sap
    from tareas t left join ordenes o on o.id = t.orden_id
    where t.componente_codigo = p_item and t.estado = 'finalizada' and t.calidad_ok is distinct from false
      and nullif(btrim(t.lote_producido), '') is not null and t.fin_real > now() - interval '180 days'
    group by 1
  ), usadas as (
    select btrim(l->>'lote') as lote, sum((l->>'cantidad')::numeric) as n
    from lotes_consumo c cross join lateral jsonb_array_elements(c.lotes) l
    where c.item_code = p_item and c.tarea_id is distinct from p_tarea
    group by 1
  )
  select h.lote, h.n - coalesce(u.n, 0), h.nro_of, h.en_sap
  from hechas h left join usadas u on u.lote = h.lote
  where h.n - coalesce(u.n, 0) > 0
  order by h.fin limit 100;
$$;
revoke all     on function lotes_producidos(text, uuid)      from public, anon;
grant  execute on function lotes_producidos(text, uuid)      to authenticated;
revoke all     on function sap_emision_espera(text, jsonb)   from public, anon, authenticated;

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
      (tipo, origen_tipo, origen_id, orden_id, doc_entry, doc_num, item_code, cantidad, lote, lotes_componentes, fecha_doc, estado, error_mensaje)
    values
      ('emision', 'lotes', c.id, t.orden_id, t.sap_abs_entry, t.sap_doc_num, c.item_code, v_cant,
       (select string_agg(l->>'lote', ', ') from jsonb_array_elements(c.lotes) l), c.lotes,
       (now() at time zone 'America/Argentina/Buenos_Aires')::date, 'pendiente',
       'Espera que entre a SAP el recibo de esa pieza (OF ' || sap_emision_espera(c.item_code, c.lotes) || '). Se manda sola.')
    on conflict (tipo, origen_tipo, origen_id) do update set
      cantidad = excluded.cantidad, lote = excluded.lote, lotes_componentes = excluded.lotes_componentes,
      estado = 'pendiente', error_codigo = null, error_mensaje = excluded.error_mensaje, proximo_intento = now(), actualizado_en = now()
    where m.estado in ('pendiente', 'error', 'bloqueado');
  end loop;
end $$;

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
      -- v2.99: la pieza todavía no entró a SAP: su lote no existe allá. Se espera.
      and (tipo = 'recibo' or sap_emision_espera(item_code, lotes_componentes) is null)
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

-- Las que quedaron en error por este motivo vuelven a esperar.
update sap_movimientos m set estado = 'pendiente', error_codigo = null, proximo_intento = now(), actualizado_en = now(),
       error_mensaje = 'Espera que entre a SAP el recibo de esa pieza (OF ' || sap_emision_espera(m.item_code, m.lotes_componentes) || '). Se manda sola.'
where m.tipo = 'emision' and m.estado = 'error' and sap_emision_espera(m.item_code, m.lotes_componentes) is not null;

commit;

-- VERIFICACIÓN
-- select doc_num, item_code, lote, estado, error_mensaje from sap_movimientos where tipo = 'emision' order by creado_en desc limit 10;
