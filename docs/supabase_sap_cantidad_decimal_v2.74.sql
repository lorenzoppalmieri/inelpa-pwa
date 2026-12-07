-- ============================================================
-- v2.74 — OF DE SAP CON CANTIDAD DECIMAL (kg, metros)
--
-- Problema (07/12/2026, INELPA-TEST): SAP manda OF hijas de semielaborados
-- que se miden en kg o metros, con cantidades como 976.4, 310.72 o 27.11.
-- El contrato exigía un entero y `ordenes.cantidad` es integer, así que esas
-- OF se rechazaban (DocEntry 532, 533, 545, 546, 550) y ALAMO las reenviaba
-- cada minuto sin éxito.
--
-- Qué hace:
--   1) ordenes.cantidad pasa de integer a numeric (los enteros quedan igual).
--   2) ordenes.sap_uom: unidad de medida de la OF que manda SAP ("Kilogramos",
--      "Metros", "Unidad"...). La PWA la muestra y, si no es "unidad",
--      permite repartir la OF en cantidades con decimales.
--   3) sap_alta_ordenes: lee plannedQty como numeric y guarda la unidad.
--
-- Idempotente. ORDEN: correr este SQL ANTES del push (la Edge Function nueva
-- ya acepta decimales; sin este SQL la base las seguiría rechazando).
-- Las tareas ya tenían cantidad numeric desde la v2.55.
-- ============================================================

-- 0) DIAGNÓSTICO (opcional, solo lectura). Si devuelve filas, hay una vista o
--    política que usa ordenes.cantidad y el ALTER del paso 1 va a fallar sin
--    cambiar nada; en ese caso avisar antes de seguir.
-- select distinct v.relname as vista
-- from pg_depend d
-- join pg_rewrite rw on rw.oid = d.objid
-- join pg_class v on v.oid = rw.ev_class
-- join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
-- where d.refobjid = 'public.ordenes'::regclass and a.attname = 'cantidad'
--   and v.oid <> 'public.ordenes'::regclass;

-- 1) cantidad: integer -> numeric (solo si todavía es integer)
do $$
begin
  if (select data_type from information_schema.columns
      where table_schema = 'public' and table_name = 'ordenes' and column_name = 'cantidad') = 'integer' then
    alter table ordenes alter column cantidad type numeric using cantidad::numeric;
  end if;
end $$;

-- 2) unidad de medida de la OF
alter table ordenes add column if not exists sap_uom text;
comment on column ordenes.sap_uom is
  'v2.74: unidad de medida de la OF según SAP (Unidad, Kilogramos, Metros...). Si no es unidad, la OF se puede repartir con decimales.';

-- 3) alta de órdenes: cantidad numeric + unidad
create or replace function sap_alta_ordenes(p_ordenes jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  o              jsonb;
  res            jsonb := '[]'::jsonb;
  v_entry        int;
  v_parent       int;
  v_id           uuid;
  v_exist        record;
  v_art          record;
  v_cat          record;
  v_modelo       text;
  v_linea        linea_prod;
  v_material     material_bobina;
  v_avisos       jsonb;
  v_cant         numeric;
begin
  for o in select value from jsonb_array_elements(p_ordenes) loop
    v_entry  := null;
    v_parent := null;
    v_id     := null;
    v_avisos := '[]'::jsonb;
    begin
      -- Los casts van DENTRO del bloque protegido: un valor inválido rechaza
      -- solo esta orden, no el lote entero.
      v_entry  := (o->>'docEntry')::int;
      v_parent := (o->>'parentDocEntry')::int;
      v_cant   := round((o->>'plannedQty')::numeric, 6);   -- v2.74: con decimales
      if v_cant is null or v_cant <= 0 then
        raise exception 'plannedQty tiene que ser mayor a 0 (llegó %)', o->>'plannedQty';
      end if;

      -- 3.1 ¿Ya existe? Reintento de red: no se toca.
      select id, item_code, cantidad, fecha_entrega into v_exist
      from ordenes where sap_abs_entry = v_entry;
      if found then
        if (v_exist.item_code, v_exist.cantidad, v_exist.fecha_entrega)
           is distinct from (o->>'itemCode', v_cant, (o->>'dueDate')::date) then
          v_avisos := v_avisos || to_jsonb('Difiere de la orden recibida originalmente; se conserva la original. Las OF no se modifican: hay que cancelarla y emitir una nueva.'::text);
        end if;
        res := res || jsonb_build_object('docEntry', v_entry, 'resultado', 'duplicada',
                                         'id', v_exist.id, 'avisos', v_avisos);
        continue;
      end if;

      -- 3.2 El artículo tiene que estar dado de alta antes (sap-articulos).
      select item_code, item_name, item_type, activo into v_art
      from sap_articulos where item_code = o->>'itemCode';
      if not found then
        res := res || jsonb_build_object(
          'docEntry', v_entry, 'resultado', 'rechazada', 'reintentable', true,
          'motivo', format('El articulo %s todavia no esta dado de alta en la PWA. Enviarlo primero por sap-articulos y reintentar esta orden.', o->>'itemCode'));
        continue;
      end if;
      if not v_art.activo then
        v_avisos := v_avisos || to_jsonb('El articulo esta marcado como inactivo.'::text);
      end if;
      if v_art.item_type = 'MP' then
        v_avisos := v_avisos || to_jsonb('El articulo es materia prima: no deberia tener orden de fabricacion.'::text);
      end if;

      -- 3.3 Datos que el front necesita (modelo, línea, material son NOT NULL).
      --     Igual que v2.40: la fuente es el artículo de SAP; modelos/componentes
      --     solo como último recurso.
      select m.linea, m.material into v_cat from modelos m where m.codigo = v_art.item_code;
      if not found then
        select c.linea, c.material into v_cat from componentes c where c.codigo = v_art.item_code;
      end if;

      v_modelo := v_art.item_name;

      v_linea := case
        when v_art.item_code ~ '^(TMR|TBR|TTR|CUBRUR|TAPRUR|PARRUR)'          then 'rural'::linea_prod
        when v_art.item_code ~ '^(TTD|CUBDIS|TAPDIS|TANDIS|PARDIS)'           then 'distribucion'::linea_prod
        when v_art.item_name ~* '\mrural\M'                                   then 'rural'::linea_prod
        when v_art.item_name ~* '\mdistribuci[oó]n\M'                         then 'distribucion'::linea_prod
        when v_cat.linea in ('distribucion', 'rural', 'general')            then v_cat.linea::linea_prod
        else null end;
      if v_linea is null then
        v_linea  := 'general';
        v_avisos := v_avisos || to_jsonb('No se pudo deducir la linea (rural/distribucion); se cargo como general.'::text);
      end if;

      v_material := case
        when v_art.item_name ~* '\m(cobre|cu)\M'           then 'cobre'::material_bobina
        when v_art.item_name ~* '\m(aluminio|al)\M'        then 'aluminio'::material_bobina
        when v_cat.material in ('cobre', 'aluminio')       then v_cat.material::material_bobina
        else null end;
      if v_material is null then
        v_material := 'cobre';
        v_avisos   := v_avisos || to_jsonb('Material no deducible del articulo; se asumio cobre.'::text);
      end if;

      -- 3.4 Alta. ON CONFLICT cubre la carrera de dos envíos simultáneos.
      insert into ordenes
        (nro_orden, modelo, material, linea, cantidad, fecha_entrega, creada_en,
         origen, sap_abs_entry, sap_doc_num, sap_parent_abs_entry, item_code,
         sap_warehouse, sap_batch, sap_status, fecha_inicio_plan, recibida_de_sap_en, sap_uom)
      values
        (coalesce(o->>'docNum', v_entry::text), v_modelo, v_material, v_linea,
         v_cant, (o->>'dueDate')::date, now(),
         'sap', v_entry, o->>'docNum', v_parent, v_art.item_code,
         o->>'warehouse', o->>'batchNumber', o->>'status', (o->>'startDate')::date, now(),
         nullif(btrim(o->>'uom'), ''))
      on conflict (sap_abs_entry) do nothing
      returning id into v_id;

      if v_id is null then
        select id into v_id from ordenes where sap_abs_entry = v_entry;
        res := res || jsonb_build_object('docEntry', v_entry, 'resultado', 'duplicada',
                                         'id', v_id, 'avisos', v_avisos);
        continue;
      end if;

      res := res || jsonb_build_object(
        'docEntry',      v_entry,
        'resultado',     'creada',
        'id',            v_id,
        'padreRecibido', case when v_parent is null then null
                              else exists (select 1 from ordenes where sap_abs_entry = v_parent) end,
        'avisos',        v_avisos);

    exception when others then
      res := res || jsonb_build_object(
        'docEntry',     coalesce(to_jsonb(v_entry), o->'docEntry'),
        'resultado',    'rechazada',
        'motivo',       sqlerrm,
        'codigoSql',    sqlstate,
        'reintentable', (sqlstate like '40%' or sqlstate like '53%' or sqlstate = '55P03'));
    end;
  end loop;
  return res;
end $$;

revoke all     on function sap_alta_ordenes(jsonb) from public, anon, authenticated;
grant  execute on function sap_alta_ordenes(jsonb) to service_role;


-- 4) VERIFICACIÓN (solo lectura)
-- select data_type from information_schema.columns
--  where table_name = 'ordenes' and column_name in ('cantidad', 'sap_uom');
--  -> numeric / text
-- Un par de minutos después del push (ALAMO reenvía cada minuto):
-- select sap_abs_entry, item_code, cantidad, sap_uom, sap_parent_abs_entry
--   from ordenes where sap_abs_entry in (532, 533, 545, 546, 550);
--  -> 5 filas con 976.4, 310.72, 40.56, 27.11 y 6.81
