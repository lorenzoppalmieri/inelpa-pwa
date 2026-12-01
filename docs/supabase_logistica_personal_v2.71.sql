-- ============================================================
-- v2.71 — EQUIPO DE LOGÍSTICA EDITABLE DESDE LA PWA
--
-- Antes el equipo del pañol (a quién Giuliano le asigna tareas) era una lista
-- fija en el código: sumar o sacar a alguien pedía una versión nueva. Ahora
-- vive en esta tabla y Lorenzo lo edita en Logística → Tareas logísticas →
-- "👥 Equipo de logística".
--
-- Nadie se borra: sacar a alguien = activo false. Sus tareas viejas siguen
-- contando en los reportes por operario.
--
-- Este script además deja hecho el cambio pedido el 01/12/2026:
--   · se SUMA Nicolás
--   · se da de BAJA Juan
--
-- ORDEN: 1) INELPA-TEST (chdzcymppxpkrivgzyrc) + probar en staging
--        2) producción (rpvwlgbwcwjllqejwzwm) ANTES del merge a main.
-- Si se hace el push sin correrlo, la app sigue andando con la lista fija de
-- siempre (con Juan y sin Nicolás) y el panel avisa que los cambios no suben.
--
-- Idempotente: se puede correr más de una vez (no pisa cambios hechos después
-- desde la app).
-- ============================================================

-- 1) Tabla ---------------------------------------------------------------------
create table if not exists public.logistica_personal (
  id               text primary key,          -- 'logistica:<nombre sin acentos>'
  origen           text not null default 'logistica',
  nombre           text not null,              -- lo que se guarda en las tareas
  activo           boolean not null default true,
  orden            integer,
  creado_en        timestamptz not null default now(),
  actualizado_en   timestamptz not null default now(),
  actualizado_por  text,
  constraint logistica_personal_origen_check check (origen in ('logistica'))
);

-- 2) Carga inicial: el equipo de siempre + el cambio pedido ---------------------
-- Los ids tienen que coincidir con idPersonalLogistica() de la app
-- (src/logistica/personal.ts): sin acentos, minúscula.
insert into public.logistica_personal (id, origen, nombre, activo, orden, actualizado_por) values
  ('logistica:guillermo',   'logistica', 'Guillermo',   true,  1, 'sql_v2.71'),
  ('logistica:maximiliano', 'logistica', 'Maximiliano', true,  2, 'sql_v2.71'),
  ('logistica:juan',        'logistica', 'Juan',        false, 3, 'sql_v2.71'),  -- baja pedida 01/12/2026
  ('logistica:lucas',       'logistica', 'Lucas',       true,  4, 'sql_v2.71'),
  ('logistica:enzo',        'logistica', 'Enzo',        true,  5, 'sql_v2.71'),
  ('logistica:orlando',     'logistica', 'Orlando',     true,  6, 'sql_v2.71'),
  ('logistica:nicolas',     'logistica', 'Nicolás',     true,  7, 'sql_v2.71')   -- alta pedida 01/12/2026
on conflict (id) do nothing;

-- 3) RLS -------------------------------------------------------------------------
-- LEE cualquier usuario activo (los selectores de todas las tablets).
-- ESCRIBE solo Lorenzo.
alter table public.logistica_personal enable row level security;

drop policy if exists logistica_personal_lectura on public.logistica_personal;
create policy logistica_personal_lectura on public.logistica_personal for select to authenticated
  using (exists (select 1 from public.usuarios u
                 where u.auth_id = (select auth.uid()) and u.activo));

drop policy if exists logistica_personal_escritura on public.logistica_personal;
create policy logistica_personal_escritura on public.logistica_personal for all to authenticated
  using (exists (select 1 from public.usuarios u
                 where u.auth_id = (select auth.uid()) and u.activo
                   and lower(u.usuario) = 'lorenzo'))
  with check (exists (select 1 from public.usuarios u
                 where u.auth_id = (select auth.uid()) and u.activo
                   and lower(u.usuario) = 'lorenzo'));

-- 4) Tiempo real: un alta o baja llega sola a las tablets -----------------------
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and tablename = 'logistica_personal') then
    alter publication supabase_realtime add table public.logistica_personal;
  end if;
end $$;

-- ============================================================
-- VERIFICACIÓN — tiene que listar 7 filas: Juan con activo = false,
-- Nicolás con activo = true.
-- ============================================================
select id, nombre, activo, orden, actualizado_por
from public.logistica_personal
order by orden nulls last, nombre;

-- ============================================================
-- APARTE (el editor de Supabase muestra solo el último resultado):
-- ¿Juan todavía tiene algo abierto? Si devuelve filas, Giuliano las tiene que
-- reasignar: la baja no las mueve sola. La app también lo avisa en el panel.
-- ============================================================
-- select 'tarea abierta' as que, id::text as id, titulo, estado::text as estado, responsables
-- from public.tareas_logistica
-- where coalesce(origen, 'logistica') = 'logistica'
--   and estado::text <> 'finalizada'
--   and ('Juan' = any(coalesce(responsables, '{}')) or responsable = 'Juan')
-- union all
-- select 'tarea repetitiva', id::text, titulo, case when activa then 'activa' else 'pausada' end, responsables
-- from public.plantillas_recurrentes
-- where coalesce(origen, 'logistica') = 'logistica'
--   and 'Juan' = any(coalesce(responsables, '{}'));
