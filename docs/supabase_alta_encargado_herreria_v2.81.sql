-- ============================================================
-- v2.81 — ALTA: cuenta "Encargado Herrería" (reemplaza a Santiago Yori)
--
-- Santiago Yori ya no está en la empresa. En su lugar va una cuenta GENERAL de
-- área (sin nombre de persona, como 'mantenimiento' o 'despacho'):
--   usuario: herreria      ->  login: herreria@inelpa.local
--   rol: encargado         (mismo nivel que Ulises Kaiser y Omar Bender)
--   grupo_nomina: herreria
--   sectores: Corte y conformado, Soldadura Dist., Soldadura Rural, Lavado y Pintura
--             (los mismos que tenía Santiago)
--
-- yori.santiago se da de BAJA (activo = false). No se borra: sus registros
-- históricos (reparaciones, validaciones, mensajes) siguen apuntando a él.
--
-- Después de correr esto: crear el login con
--   node scripts/crear_cuentas_auth.mjs
-- (crea herreria@inelpa.local Y vincula el auth_id en un solo paso).
-- NO crearlo a mano en Authentication: el panel no completa el auth_id y el
-- login falla con "La cuenta no tiene un perfil de planta asignado".
--
-- Correr primero en INELPA-TEST y después en la oficial. Idempotente.
-- ============================================================

-- ------------------------------------------------------------
-- 0) DIAGNÓSTICO (solo lectura). Mirá esto antes de seguir:
--    - 'herreria' NO tiene que existir todavía (si aparece, avisá: alguien
--      pudo haber cargado una cuenta con ese nombre para otra cosa).
--    - yori.santiago tiene que aparecer, hoy activo.
-- ------------------------------------------------------------
-- select u.usuario, u.nombre, u.rol, u.grupo_nomina, u.activo,
--        (u.auth_id is not null) as tiene_login,
--        string_agg(us.sector_id, ', ' order by us.sector_id) as sectores
-- from usuarios u
-- left join usuario_sectores us on us.usuario_id = u.id
-- where u.usuario in ('herreria', 'yori.santiago') or u.nombre ilike '%yori%'
-- group by u.usuario, u.nombre, u.rol, u.grupo_nomina, u.activo, u.auth_id;

-- ------------------------------------------------------------
-- 1) PERFIL
-- ------------------------------------------------------------
insert into usuarios (nombre, usuario, rol, grupo_nomina, activo) values
  ('Encargado Herrería', 'herreria', 'encargado', 'herreria', true)
on conflict (usuario) do update set
  nombre       = excluded.nombre,
  rol          = excluded.rol,
  grupo_nomina = excluded.grupo_nomina,
  activo       = true;

-- ------------------------------------------------------------
-- 2) SECTORES que gestiona (los mismos que tenía Santiago)
-- ------------------------------------------------------------
insert into usuario_sectores (usuario_id, sector_id)
select u.id, s.sector_id
from usuarios u
join (values
  ('herreria', 'corte_conformado'),
  ('herreria', 'soldadura_dist'),
  ('herreria', 'soldadura_rural'),
  ('herreria', 'lavado_pintura')
) as s(usuario, sector_id) on s.usuario = u.usuario
on conflict do nothing;

-- ------------------------------------------------------------
-- 3) BAJA de Santiago Yori (no se borra; deja de poder entrar)
-- ------------------------------------------------------------
update usuarios set activo = false where usuario = 'yori.santiago';

-- ============================================================
-- 4) VERIFICACIÓN
-- ============================================================
-- select u.usuario, u.nombre, u.rol, u.grupo_nomina, u.activo,
--        (u.auth_id is not null) as tiene_login,
--        string_agg(us.sector_id, ', ' order by us.sector_id) as sectores
-- from usuarios u
-- left join usuario_sectores us on us.usuario_id = u.id
-- where u.usuario in ('herreria', 'yori.santiago', 'kaiser.ulises', 'bender.omar')
-- group by u.usuario, u.nombre, u.rol, u.grupo_nomina, u.activo, u.auth_id
-- order by u.usuario;
--
-- Esperado:
--   herreria      | Encargado Herrería | encargado | herreria | true
--                   sectores: corte_conformado, lavado_pintura, soldadura_dist, soldadura_rural
--                   tiene_login: false ANTES del script, true DESPUÉS
--   yori.santiago | ... | activo = false
--   kaiser.ulises / bender.omar: rol encargado (mismo nivel)

-- ============================================================
-- 5) SOLO SI el login falla con "La cuenta no tiene un perfil de planta"
--    (pasa si la cuenta se creó a mano en Authentication).
-- ============================================================
-- update usuarios u set auth_id = a.id from auth.users a
-- where lower(a.email) = u.usuario || '@inelpa.local' and u.auth_id is distinct from a.id;
