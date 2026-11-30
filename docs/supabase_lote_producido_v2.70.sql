-- ============================================================
-- v2.70 — LOTE DE LA PIEZA FABRICADA
--
-- Para dar de alta en SAP un semielaborado que maneja lote (bobina, cuba,
-- parte activa...), el recibo de producción tiene que llevar el número de
-- lote. Decisión de Lorenzo (30/11/2026): lo carga el OPERARIO al finalizar
-- la tarea, y solo cuando el artículo maneja lote en SAP.
--
--   1) tareas.lote_producido: el lote que el operario le puso a lo que fabricó
--      en esa tarea. Opcional (la mayoría de las tareas no lo llevan).
--      Hasta 36 caracteres: el máximo que acepta SAP para un número de lote.
--   2) v_articulos_sap_vigentes: los artículos de las OF de SAP vigentes con
--      su marca "maneja lote". La PWA la baja a cada equipo para saber si
--      tiene que pedir el lote (son cientos de filas, no los 5.000 artículos).
--      Mismo criterio de "vigente" que v_receta_materiales (v2.57).
--
-- Idempotente. ORDEN: correr ANTES de publicar el código v2.70
-- (INELPA-TEST -> staging; después producción -> main).
-- ============================================================

-- 1) Lote de la pieza en la tarea
alter table tareas add column if not exists lote_producido text;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tareas_lote_producido_largo' and conrelid = 'public.tareas'::regclass
  ) then
    alter table tareas add constraint tareas_lote_producido_largo
      check (lote_producido is null or (length(lote_producido) between 1 and 36));
  end if;
end $$;

comment on column tareas.lote_producido is
  'v2.70: número de lote que el operario le asignó a la pieza fabricada en esta tarea (para el recibo de producción en SAP).';

-- 2) Artículos de las OF de SAP vigentes (solo lectura, respeta RLS)
create or replace view v_articulos_sap_vigentes
with (security_invoker = true) as
select
  a.item_code   as id,
  a.item_name,
  a.item_type,
  a.uom,
  a.maneja_lote
from sap_articulos a
where a.item_code in (
  select o.item_code
  from ordenes o
  where o.origen = 'sap'
    and o.item_code is not null
    and (o.fecha_entrega is null
         or o.fecha_entrega >= current_date - 60
         or exists (select 1 from tareas t where t.orden_id = o.id and t.estado <> 'finalizada'))
);

comment on view v_articulos_sap_vigentes is
  'v2.70: artículos de las OF de SAP vigentes, con maneja_lote. La PWA los usa para pedir el lote al finalizar.';

revoke all    on v_articulos_sap_vigentes from anon;
grant  select on v_articulos_sap_vigentes to authenticated;

-- ------------------------------------------------------------
-- VERIFICACIÓN
-- ------------------------------------------------------------
-- select count(*), count(*) filter (where maneja_lote) from v_articulos_sap_vigentes;
-- select id, sector_id, cantidad, lote_producido from tareas where lote_producido is not null order by fin_real desc limit 20;
