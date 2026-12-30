-- ============================================================
-- ALTA: Fiorela Blua (Logística) — 30/12/2026
--
-- Trabaja a la par de Giuliano: organiza y cotiza transportes, para el ingreso
-- de mercadería y para el despacho de transformadores.
--   usuario: blua.fiorela   rol: logistica   (igual que giuliano_logistica)
-- Sin sectores: el rol Logística ve toda la planta en solo lectura.
--
-- Los permisos de responsable (Fletes, Reportes, crear/borrar tareas y despachos)
-- los da el código: RESPONSABLES_AREA_LOGISTICA en src/auth/roles.ts.
--
-- Después: node scripts/crear_cuentas_auth.mjs (crea el login y lo vincula).
-- NO crear el login a mano en Authentication.
-- Correr primero en INELPA-TEST y después en la oficial. Se puede repetir.
-- ============================================================

-- 0) ANTES (solo lectura). Tiene que devolver 0 filas. Si aparece alguien, avisá.
-- select usuario, nombre, rol, activo from usuarios
-- where usuario ilike '%blua%' or nombre ilike '%blua%' or nombre ilike '%fiorel%';

-- 1) PERFIL
insert into usuarios (nombre, usuario, rol, grupo_nomina, activo) values
  ('Blua Fiorela', 'blua.fiorela', 'logistica', null, true)
on conflict (usuario) do update set
  nombre = excluded.nombre, rol = excluded.rol, grupo_nomina = excluded.grupo_nomina, activo = true;

-- 2) VERIFICACIÓN: las dos con rol logistica. tiene_login = true recién después del script.
select usuario, nombre, rol, activo, (auth_id is not null) as tiene_login
from usuarios where usuario in ('blua.fiorela', 'giuliano_logistica') order by usuario;
