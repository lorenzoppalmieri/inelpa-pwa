-- ============================================================
-- v2.96 — DESCRIPCIÓN DE LOS INSUMOS QUE SAP NO MANDA COMO ARTÍCULO
--
-- 28/12/2026: 74 de los 617 materiales de las recetas vigentes se veían con el
-- código solo (HIECHA0000002, PINVAR0000001...): el envío de artículos no los
-- incluye ni trae itemName en la receta. El worker pide a SAP el nombre de los
-- que faltan y lo guarda en la receta (child_name). Si después SAP manda el
-- artículo, manda el maestro (la vista usa primero sap_articulos).
--
-- Idempotente. Requiere v2.72. ORDEN: SQL, push, worker.
-- ============================================================
create or replace function sap_nombres_faltantes(p_limite int default 50)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x.child_code), '[]'::jsonb)
  from (select distinct child_code from v_receta_materiales
        where child_name is null order by child_code
        limit greatest(1, least(coalesce(p_limite, 50), 500))) x;
$$;

-- p = { "HIECHA0000002": "Chapa Negra LC...", ... }
create or replace function sap_nombres_guardar(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update sap_articulo_bom b set child_name = left(btrim(e.value), 200)
    from jsonb_each_text(coalesce(p, '{}'::jsonb)) e
   where b.child_code = e.key and b.child_name is null and nullif(btrim(e.value), '') is not null;
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'lineas', n);
end $$;

revoke all     on function sap_nombres_faltantes(int)  from public, anon, authenticated;
revoke all     on function sap_nombres_guardar(jsonb)  from public, anon, authenticated;
grant  execute on function sap_nombres_faltantes(int)  to service_role;
grant  execute on function sap_nombres_guardar(jsonb)  to service_role;

-- VERIFICACIÓN (con el worker 2.96 corriendo; tiene que tender a 0):
-- select count(distinct child_code) from v_receta_materiales where child_name is null;
