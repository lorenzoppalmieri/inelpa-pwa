-- ============================================================
-- v2.76 — CORTES DE LUZ POR PERSONA
--
-- Problema: a veces el corte no baja un sector entero sino algunas máquinas
-- (p. ej. 3 de las bobinadoras de un sector). Hasta ahora el corte solo se podía
-- cargar por sector completo, así que o se le sumaba la parada a gente que siguió
-- trabajando, o no se cargaba y les quedaba demora sin justificar a los que sí
-- frenaron.
--
-- Solución: el corte guarda, además de los sectores enteros, una lista de
-- personas (id de usuario). La parada se le suma a una tarea si su sector está
-- entero en el corte O si la ejecutaba una de esas personas.
-- Sin sectores ni personas = toda la planta (igual que antes).
--
-- Solo agrega una columna con default: los cortes ya cargados no cambian.
-- Correr ANTES de subir el código. Es idempotente.
-- ============================================================

alter table public.cortes_luz
  add column if not exists operarios text[] not null default '{}';

comment on column public.cortes_luz.operarios is
  'v2.76: ids de usuario afectados puntualmente (se suman a los sectores enteros). Vacío y sin sectores = toda la planta.';

-- ------------------------------------------------------------
-- Verificación: tiene que devolver una fila, tipo ARRAY, default '{}'.
-- ------------------------------------------------------------
-- select column_name, data_type, column_default
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'cortes_luz' and column_name = 'operarios';
