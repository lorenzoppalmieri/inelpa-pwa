-- ============================================================
-- v3.05 — LOTES DE BOBINA AT / BT Y NÚCLEO DE UNA PARTE ACTIVA
--
-- La planilla de Parte Activa pedía tipear los códigos de bobina, que Logística ya
-- cargó al entregar. Se completan solos:
--   · AT y núcleo: los lotes que Logística entregó a la tarea.
--   · BT: si no se entregó suelta, la que consumió la tarea que bobinó esa AT.
-- Es una función porque el operario de Montaje no ve las tareas de Bobinado (RLS).
-- Devuelve solo artículo, nombre y lote.
--
-- Si un lote de AT salió de varias bobinas con BT distintas (p. ej. todo "001"), no
-- se puede saber cuál es: no devuelve la BT y se escribe a mano. Nunca adivina.
--
-- Idempotente. ORDEN: antes de publicar la v3.05. Sin esto la app funciona igual,
-- pero no completa la BT.
-- ============================================================
create or replace function bobinas_de_tarea(p_tarea uuid)
returns table (item_code text, nombre text, lote text)
language sql stable security definer set search_path = public as $$
  with directas as (
    select c.item_code, btrim(l->>'lote') as lote
    from lotes_consumo c cross join lateral jsonb_array_elements(c.lotes) l
    where c.tarea_id = p_tarea and c.item_code ~ '^(BOBALT|BOBBAJ|NUC)' and nullif(btrim(l->>'lote'), '') is not null
  ), de_at as (
    select d.item_code as at_item, d.lote as at_lote, min(c.item_code) as item_code, min(btrim(l->>'lote')) as lote
    from directas d
    join tareas h on h.componente_codigo = d.item_code and btrim(h.lote_producido) = d.lote and h.estado = 'finalizada'
    join lotes_consumo c on c.tarea_id = h.id and c.item_code ~ '^BOBBAJ'
    cross join lateral jsonb_array_elements(c.lotes) l
    where d.item_code ~ '^BOBALT' and nullif(btrim(l->>'lote'), '') is not null
    group by d.item_code, d.lote
    having count(distinct (c.item_code, btrim(l->>'lote'))) = 1
  ), todas as (
    select item_code, lote from directas
    union
    select item_code, lote from de_at
    where not exists (select 1 from directas x where x.item_code ~ '^BOBBAJ')
  )
  select t.item_code, a.item_name, t.lote from todas t left join sap_articulos a on a.item_code = t.item_code
  order by t.item_code, t.lote;
$$;
revoke all    on function bobinas_de_tarea(uuid) from public, anon;
grant execute on function bobinas_de_tarea(uuid) to authenticated;

-- VERIFICAR (parte activa de la OF 1158: 3 AT, 3 BT y el núcleo):
-- select b.* from tareas t join ordenes o on o.id = t.orden_id cross join lateral bobinas_de_tarea(t.id) b where o.sap_doc_num = '1158';
