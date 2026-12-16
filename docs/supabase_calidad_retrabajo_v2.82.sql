-- ============================================================
-- v2.82 — CONTROLES DE CALIDAD: "RETRABAJO" DEL ENCARGADO
--
-- Además de firmar, el encargado puede mandar una pieza a retrabajo (desde la
-- planilla o desde las piezas terminadas). Eso crea una tarea de reparación
-- para quien la fabricó y abre el retrabajo en SGO. Si salió de una planilla,
-- la planilla guarda el vínculo: qué tarea de retrabajo se generó, quién, cuándo
-- y por qué.
--
-- Requiere el v2.80 (tabla controles_calidad). Correr ANTES de subir el código.
-- Idempotente.
-- ============================================================

alter table public.controles_calidad add column if not exists retrabajo_tarea_id text;
alter table public.controles_calidad add column if not exists retrabajo_por      text;
alter table public.controles_calidad add column if not exists retrabajo_en       timestamptz;
alter table public.controles_calidad add column if not exists retrabajo_motivo   text;

-- ------------------------------------------------------------
-- Verificación: tienen que aparecer las 4 columnas.
-- select column_name from information_schema.columns
-- where table_schema = 'public' and table_name = 'controles_calidad' and column_name like 'retrabajo%';
-- ------------------------------------------------------------
