-- ============================================================
-- v2.80 — CONTROLES DE CALIDAD (las planillas RIT 8.5.1, en digital)
--
-- Reemplaza el papel de:
--   R.I.T. 8.5.1/28 Herrería-Lavado-Pintura Distribución v04
--   R.I.T. 8.5.1/23 Montaje Distribución v08
--   R.I.T. 8.5.1/27 Montaje Rural v05
--
-- Una fila = una planilla completada:
--   - la del colaborador al finalizar su tarea (id cc_<tarea>, una por tarea);
--   - el control final del trafo, una fila por columna:
--     cf_montaje_<ficha lab> (Encargado de Montaje) y cf_pt_<ficha lab>
--     (Producto Terminado). Van separadas para que nadie le pise la columna al
--     otro al guardar.
-- `respuestas`: { "4.1.3": {"r":"ok"} , "4.1.4": {"r":"no","obs":"..."} }
-- `datos`: encabezado y mediciones (códigos de bobina, espesores, horarios).
-- Se guardan RIT y versión: si mañana cambia la planilla, lo viejo se sigue
-- leyendo con la versión con la que se completó.
--
-- Correr ANTES de subir el código. Es idempotente.
-- ============================================================

create table if not exists public.controles_calidad (
  id              text primary key,
  formulario      text not null,
  rit             text not null,
  version         text not null,
  etapa           text,                       -- solo control final: montaje | pt
  tarea_id        text,
  laboratorio_id  text,
  despacho_id     text,
  sector_id       text,
  linea           text,
  modelo          text,
  nro_serie       text,
  ot              text,
  respuestas      jsonb not null default '{}'::jsonb,
  datos           jsonb not null default '{}'::jsonb,
  resultado       text not null default 'ok', -- ok | con_no
  items_no        integer not null default 0,
  completado_por  text,
  completado_en   timestamptz,
  validado_por    text,                       -- firma del encargado (Herrería)
  validado_en     timestamptz,
  obs_encargado   text,
  actualizado_en  timestamptz not null default now()
);

create index if not exists controles_calidad_tarea_idx on public.controles_calidad (tarea_id);
create index if not exists controles_calidad_lab_idx   on public.controles_calidad (laboratorio_id);
create index if not exists controles_calidad_fecha_idx on public.controles_calidad (completado_en desc);

-- ------------------------------------------------------------
-- RLS: lo completan operarios, encargados y Despacho; lo leen todos los
-- logueados (mismo criterio que laboratorio y despachos).
-- ------------------------------------------------------------
alter table public.controles_calidad enable row level security;

drop policy if exists controles_calidad_select on public.controles_calidad;
create policy controles_calidad_select on public.controles_calidad
  for select to authenticated using (true);

drop policy if exists controles_calidad_write on public.controles_calidad;
create policy controles_calidad_write on public.controles_calidad
  for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- REALTIME: para que el encargado vea al toque lo que se completa en planta.
-- ------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'controles_calidad'
  ) then
    alter publication supabase_realtime add table public.controles_calidad;
  end if;
end $$;

-- ------------------------------------------------------------
-- Verificación:
--   select formulario, resultado, count(*) from controles_calidad group by 1, 2 order by 1;
-- ------------------------------------------------------------
