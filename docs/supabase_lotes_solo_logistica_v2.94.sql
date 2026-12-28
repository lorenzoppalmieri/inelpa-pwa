-- ============================================================
-- v2.94 — LA EMISIÓN ES SIEMPRE Y SOLO DE LOGÍSTICA (Lorenzo, 28/12/2026)
--
-- El operario ya no carga lotes de componentes: solo el de la pieza que fabrica
-- (recibo). Se quita el permiso de escritura a operario y encargado. Mismo
-- criterio que la entrega de materiales (v2.58): logística, y planificación como
-- respaldo. Los lotes ya cargados quedan. Idempotente. Requiere v2.93.
-- Correr DESPUÉS de publicar la PWA v2.94.
-- ============================================================
drop policy if exists wr_lotes_consumo on lotes_consumo;
create policy wr_lotes_consumo on lotes_consumo for all to authenticated
  using      ((select app_rol()) in ('logistica', 'planificador'))
  with check ((select app_rol()) in ('logistica', 'planificador'));

-- VERIFICACIÓN: select policyname, qual from pg_policies where tablename = 'lotes_consumo';
