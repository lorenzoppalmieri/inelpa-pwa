-- ============================================================
-- v2.78 — "¡MULTIPLIQUEMOS PARA PODER COMPETIR!": EL NÚMERO SALE DE LABORATORIO
--
-- En v2.77 el indicador contaba lo ENCUBADO en Montaje PO. Se corrige: el
-- número correcto son los transformadores ENSAYADOS Y APROBADOS por
-- Laboratorio. Un trafo encubado que rechaza no es producción terminada.
--
-- Qué cuenta (tabla `laboratorio`):
--   1. Ficha finalizada con resultado 'aprobado' (las anuladas no cuentan).
--   2. Cada transformador UNA sola vez, en el mes de su PRIMERA aprobación.
--      Se identifica por N° de serie; si no tiene serie, por la ficha.
--      Así un trafo que se re-ensaya no suma dos veces.
--   3. NO cuentan las reparaciones de servicio (equipos que vuelven de un
--      cliente): fichas que salen de una tarea de tipo 'reparacion'...
--      ...SALVO que esa serie haya tenido antes un rechazo ('retrabajo') en
--      Laboratorio: ahí es un retrabajo interno de un trafo nuestro, que cuenta
--      cuando por fin aprueba.
--   4. Fecha: la de finalización de la ficha (finalizada_en).
--
-- Solo reemplaza la función. Requiere haber corrido antes el v2.77
-- (tabla app_parametros). Es idempotente.
-- ============================================================

create or replace function public.indicador_competencia(p_desde timestamptz, p_hasta timestamptz)
returns json
language sql
stable
security definer
set search_path = public
as $$
  with aprobadas as (
    select l.id,
           l.finalizada_en,
           l.tarea_origen_id,
           coalesce(nullif(trim(l.nro_serie), ''), 'ficha:' || l.id) as unidad
    from laboratorio l
    where l.estado = 'finalizada'
      and l.resultado = 'aprobado'
      and l.finalizada_en is not null
  ),
  validas as (
    select a.*
    from aprobadas a
    where not exists (
      -- reparación de servicio: viene de una tarea de reparación...
      select 1 from tareas t
      -- tareas.id es uuid y laboratorio.tarea_origen_id es text: se compara como texto
      -- (castear al revés fallaría si alguna ficha vieja tuviera un id no-uuid).
      where t.id::text = a.tarea_origen_id
        and t.tipo = 'reparacion'
        -- ...y esa serie nunca fue rechazada antes por Laboratorio.
        and not exists (
          select 1 from laboratorio r
          where r.id <> a.id
            and r.resultado = 'retrabajo'
            and coalesce(nullif(trim(r.nro_serie), ''), 'ficha:' || r.id) = a.unidad
        )
    )
  ),
  primera as (
    select unidad, min(finalizada_en) as primera_aprobacion
    from validas
    group by unidad
  )
  select json_build_object(
    'aprobados', (
      select count(*) from primera
      where primera_aprobacion >= p_desde and primera_aprobacion < p_hasta
    ),
    'dotacion', (select valor from app_parametros where clave = 'dotacion_colaboradores'),
    'dotacion_actualizada_en', (select actualizado_en from app_parametros where clave = 'dotacion_colaboradores'),
    'dotacion_actualizada_por', (select actualizado_por from app_parametros where clave = 'dotacion_colaboradores')
  )
$$;

revoke all on function public.indicador_competencia(timestamptz, timestamptz) from public, anon;
grant execute on function public.indicador_competencia(timestamptz, timestamptz) to authenticated;

-- ------------------------------------------------------------
-- Verificación:
--   select indicador_competencia(date_trunc('month', now()), now() + interval '1 day');
--   -> {"aprobados": N, "dotacion": 81, ...}
--
-- Control cruzado: fichas aprobadas este mes, una fila por trafo. Tiene que dar
-- N (o un poco más si alguna es reparación de servicio o un re-ensayo de un
-- trafo que ya había aprobado antes):
--   select coalesce(nullif(trim(nro_serie), ''), id) as unidad, modelo, cliente, finalizada_en
--   from laboratorio
--   where estado = 'finalizada' and resultado = 'aprobado'
--     and finalizada_en >= date_trunc('month', now())
--   order by finalizada_en;
-- ------------------------------------------------------------
