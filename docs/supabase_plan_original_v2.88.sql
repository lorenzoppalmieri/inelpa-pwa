-- ============================================================
-- FECHA PLANIFICADA ORIGINAL — LA FOTO QUE NO SE TOCA   (v2.88)
--
-- PROBLEMA: el KPI "Cumplimiento del fin planificado" de SGO comparaba contra
-- `inicio_planificado`, que se reescribe cada vez que se mueve la barra en el
-- Gantt. Reprogramar una tarea atrasada la volvía "cumplida".
--
-- SOLUCIÓN: `inicio_planificado_original` guarda la PRIMERA fecha que tuvo la
-- tarea. La escribe la base (trigger), no la app: así vale igual para una
-- tablet con la versión vieja, para SAP y para una carga manual, y nadie la
-- puede pisar al reprogramar.
--
-- HISTORIAL: de las tareas que ya existen no se puede recuperar la fecha
-- original. Se copia la actual: exacta para las que nunca se movieron,
-- aproximada para el resto. El KPI es exacto para lo creado de acá en adelante.
--
-- IDEMPOTENTE. ORDEN: antes o después del deploy, da igual (sin la columna, la
-- app sigue usando inicio_planificado como hasta hoy).
-- NO toca el Gantt, SAP ni los permisos (RLS).
-- ============================================================
BEGIN;

ALTER TABLE tareas ADD COLUMN IF NOT EXISTS inicio_planificado_original timestamptz;

COMMENT ON COLUMN tareas.inicio_planificado_original IS
  'Primera fecha planificada. La fija el trigger y no cambia al reprogramar. Base del KPI de cumplimiento de SGO.';

UPDATE tareas
SET inicio_planificado_original = inicio_planificado
WHERE inicio_planificado_original IS NULL AND inicio_planificado IS NOT NULL;

CREATE OR REPLACE FUNCTION fijar_plan_original() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.inicio_planificado_original IS NOT NULL THEN
    NEW.inicio_planificado_original := OLD.inicio_planificado_original;
  ELSE
    NEW.inicio_planificado_original := COALESCE(NEW.inicio_planificado_original, NEW.inicio_planificado);
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_plan_original ON tareas;
CREATE TRIGGER trg_plan_original BEFORE INSERT OR UPDATE ON tareas
  FOR EACH ROW EXECUTE FUNCTION fijar_plan_original();

COMMIT;

-- Verificación: sin_original tiene que dar 0.
SELECT count(*) FILTER (WHERE inicio_planificado IS NOT NULL AND inicio_planificado_original IS NULL) AS sin_original,
       count(*) FILTER (WHERE inicio_planificado_original IS DISTINCT FROM inicio_planificado)         AS reprogramadas,
       count(*) AS total
FROM tareas;
