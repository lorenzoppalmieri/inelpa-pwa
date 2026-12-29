-- ============================================================
-- v3.03 — PRENSAYUGOS INFERIORES CORRIDOS UN LUGAR (solo PRODUCCION, una vez)
--
-- El catálogo viejo de la PWA se salteó "Prensayugo Distribucion Inferior 40/13 Al"
-- (PREINF0000114 en SAP). Desde ahí, 39 códigos quedaron corridos un número:
-- la PWA guardaba PREINF0000115 para el 100/13, y en SAP el 100/13 es PREINF0000116.
-- La v3.03 corrige el catálogo. Las tareas VIEJAS, cargadas a mano, tienen guardado
-- el código corrido: sin este ajuste pasarían a mostrarse con otra potencia.
--
-- NO toca las tareas de OF de SAP: esas ya tienen el código correcto.
-- Se puede correr dos veces: la marca en `correcciones_datos` evita correrlo de nuevo.
-- ORDEN: en el pase a producción, justo ANTES de publicar la v3.03 en main.
-- En INELPA-TEST no hace falta.
-- ============================================================

-- 1) MIRAR ANTES (solo lectura):
-- select t.componente_codigo, o.origen, count(*) from tareas t left join ordenes o on o.id = t.orden_id
--  where t.componente_codigo between 'PREINF0000114' and 'PREINF0000152' group by 1, 2 order by 1;
-- Planos de esos códigos (si hay, revisar a mano cuál es cuál):
-- select componente_codigo, nombre_archivo from planos where componente_codigo between 'PREINF0000114' and 'PREINF0000152';

create table if not exists correcciones_datos (id text primary key, aplicada_en timestamptz not null default now(), filas int);
alter table correcciones_datos enable row level security;
revoke all on correcciones_datos from anon, authenticated;

do $$
declare n int;
begin
  insert into correcciones_datos (id) values ('prensayugos_v3.03') on conflict do nothing;
  if not found then raise notice 'Ya estaba aplicada: no se cambia nada.'; return; end if;
  update tareas t
     set componente_codigo = 'PREINF' || lpad((right(t.componente_codigo, 7)::int + 1)::text, 7, '0')
   where t.componente_codigo ~ '^PREINF[0-9]{7}$'
     and t.componente_codigo between 'PREINF0000114' and 'PREINF0000152'
     and not exists (select 1 from ordenes o where o.id = t.orden_id and o.origen = 'sap');
  get diagnostics n = row_count;
  update correcciones_datos set filas = n where id = 'prensayugos_v3.03';
  raise notice 'Tareas corregidas: %', n;
end $$;

-- 2) VERIFICAR:
-- select * from correcciones_datos;
