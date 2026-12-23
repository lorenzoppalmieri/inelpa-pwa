-- ============================================================
-- JORNADA REDUCIDA / HORARIO ESPECIAL   (v2.89)
--
-- Un día cargado en Planificación › Feriados puede ser:
--   - día completo sin trabajo (como siempre), o
--   - jornada especial: la planta trabaja solo de hora_desde a hora_hasta.
--
-- Los feriados ya cargados quedan en false = día completo: no cambian.
-- ORDEN: correr ANTES de subir el código. IDEMPOTENTE. No toca permisos.
-- ============================================================
begin;

alter table feriados add column if not exists es_jornada_reducida boolean not null default false;
alter table feriados add column if not exists hora_desde time;
alter table feriados add column if not exists hora_hasta time;

-- Una jornada especial sin horas (o al revés) no puede existir.
alter table feriados drop constraint if exists feriados_jornada_ok;
alter table feriados add constraint feriados_jornada_ok check (
  not es_jornada_reducida
  or (hora_desde is not null and hora_hasta is not null and hora_hasta > hora_desde)
);

commit;

-- Que la API vea las columnas nuevas ya mismo.
notify pgrst, 'reload schema';

-- Verificación: los feriados de siempre tienen que figurar todos en false.
select fecha, descripcion, es_jornada_reducida, hora_desde, hora_hasta from feriados order by fecha;
