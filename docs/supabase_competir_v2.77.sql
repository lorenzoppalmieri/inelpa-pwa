-- ============================================================
-- v2.77 — "¡MULTIPLIQUEMOS PARA PODER COMPETIR!"
--
-- Banner en todas las vistas con el ratio transformadores / colaborador:
--   partimos de 1/18, la competencia está en 1/42 (anual).
--
-- Hacen falta dos datos que hoy no todos los equipos pueden ver:
--
-- 1) LA DOTACIÓN (hoy 81). No sale de la tabla de usuarios: ahí no está toda
--    la gente (administración, ventas, etc.). La carga a mano el planificador
--    en Planificación → Colaboradores. Se guarda en `app_parametros`, una tabla
--    clave/valor chica pensada para reusar con otros parámetros de planta.
--
-- 2) LO ENCUBADO EN EL PERÍODO. Un operario solo puede leer las tareas de sus
--    sectores (RLS de `tareas`), así que su tablet no puede contar lo que se
--    encubó en Montaje PO. La función `indicador_competencia` cuenta del lado
--    del servidor y devuelve SOLO dos números: no expone ninguna tarea.
--
-- Qué cuenta como "encubado": tarea FINALIZADA de Montaje PO Rural o Montaje PO
-- Distribución, con fin_real dentro del rango, sin reparaciones ni prototipos.
-- Es el mismo criterio que el "Promedio encubado" de Planificación (v2.24).
-- En Montaje PO cada tarea es un transformador (no lleva cantidad).
--
-- Correr ANTES de subir el código. Es idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- 1) Parámetros de planta
-- ------------------------------------------------------------
create table if not exists public.app_parametros (
  clave           text primary key,
  valor           numeric not null,
  actualizado_en  timestamptz not null default now(),
  actualizado_por text
);

insert into public.app_parametros (clave, valor, actualizado_por)
values ('dotacion_colaboradores', 81, 'carga inicial v2.77')
on conflict (clave) do nothing;

alter table public.app_parametros enable row level security;

-- La lee cualquiera logueado (el banner la muestra en todas las vistas).
drop policy if exists app_parametros_select on public.app_parametros;
create policy app_parametros_select on public.app_parametros
  for select to authenticated using (true);

-- La cambia solo el planificador.
drop policy if exists app_parametros_write on public.app_parametros;
create policy app_parametros_write on public.app_parametros
  for all to authenticated
  using ((select app_rol()) = 'planificador')
  with check ((select app_rol()) = 'planificador');

-- ------------------------------------------------------------
-- 2) Indicador: encubados en el rango + dotación vigente
-- ------------------------------------------------------------
create or replace function public.indicador_competencia(p_desde timestamptz, p_hasta timestamptz)
returns json
language sql
stable
security definer
set search_path = public
as $$
  select json_build_object(
    'encubados', (
      select count(*)
      from tareas t
      where t.sector_id in ('montaje_po_dist', 'montaje_po_rural')
        and t.estado = 'finalizada'
        and coalesce(t.tipo, 'fabricacion') <> 'reparacion'
        and not coalesce(t.es_prototipo, false)
        and t.fin_real >= p_desde
        and t.fin_real <  p_hasta
    ),
    'dotacion', (select valor from app_parametros where clave = 'dotacion_colaboradores'),
    'dotacion_actualizada_en', (select actualizado_en from app_parametros where clave = 'dotacion_colaboradores'),
    'dotacion_actualizada_por', (select actualizado_por from app_parametros where clave = 'dotacion_colaboradores')
  )
$$;

revoke all on function public.indicador_competencia(timestamptz, timestamptz) from public, anon;
grant execute on function public.indicador_competencia(timestamptz, timestamptz) to authenticated;

-- ------------------------------------------------------------
-- Verificación (correr suelta, logueado o desde el editor SQL):
--   select * from app_parametros;
--   -> dotacion_colaboradores | 81
--
--   select indicador_competencia(date_trunc('month', now()), now() + interval '1 day');
--   -> {"encubados": N, "dotacion": 81, ...}
--
-- Control cruzado del conteo del mes (tiene que dar el mismo N):
--   select sector_id, count(*) from tareas
--   where sector_id in ('montaje_po_dist','montaje_po_rural') and estado = 'finalizada'
--     and coalesce(tipo,'fabricacion') <> 'reparacion' and not coalesce(es_prototipo,false)
--     and fin_real >= date_trunc('month', now())
--   group by 1;
-- ------------------------------------------------------------
