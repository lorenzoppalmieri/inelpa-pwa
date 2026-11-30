import { describe, expect, it } from 'vitest'
import type { ArticuloSap, OrdenProduccion, Tarea } from '../../types'
import { MAX_LOTE, requiereLote, validarLote } from '../loteProducido'
import { articuloSapFromRow, tareaFromRow, tareaToRow } from '../../sync/mappers'

// ============================================================
// v2.70 — El operario carga el lote de la pieza al finalizar, solo si el
// artículo maneja lote en SAP. Códigos reales de INELPA-TEST (OF 323:
// BOBALT0000178, maneja lote).
// ============================================================
const of = (itemCode: string, over: Partial<OrdenProduccion> = {}): OrdenProduccion => ({
  id: 'of', nroOrden: '323', modelo: itemCode, material: 'cobre', linea: 'distribucion', cantidad: 2,
  fechaEntrega: '', origen: 'sap', sapDocEntry: 540, itemCode, ...over,
} as OrdenProduccion)
const art = (id: string, manejaLote: boolean): ArticuloSap => ({ id, nombre: id, manejaLote })
const t = (sectorId: Tarea['sectorId'], over: Partial<Tarea> = {}) => ({ tipo: 'fabricacion', sectorId, ...over }) as Tarea

describe('cuándo se pide el lote', () => {
  it('bobina de una OF de SAP que maneja lote, en bobinado: sí', () => {
    expect(requiereLote(t('bob_dist_at'), of('BOBALT0000178'), art('BOBALT0000178', true))).toBe(true)
  })

  it('si el artículo no maneja lote: no', () => {
    expect(requiereLote(t('bob_dist_at'), of('BOBALT0000178'), art('BOBALT0000178', false))).toBe(false)
  })

  it('OF cargada a mano, reparación o prototipo: no', () => {
    expect(requiereLote(t('bob_dist_at'), of('BOBALT0000178', { origen: undefined }), art('BOBALT0000178', true))).toBe(false)
    expect(requiereLote(t('bob_dist_at', { tipo: 'reparacion' }), of('BOBALT0000178'), art('BOBALT0000178', true))).toBe(false)
    expect(requiereLote(t('bob_dist_at', { esPrototipo: true }), of('BOBALT0000178'), art('BOBALT0000178', true))).toBe(false)
  })

  it('pintar la cuba no vuelve a pedir el lote: lo pone quien la suelda', () => {
    const cuba = of('CUBDIS0000047')
    expect(requiereLote(t('soldadura_dist'), cuba, art('CUBDIS0000047', true))).toBe(true)
    expect(requiereLote(t('soldadura_rural'), cuba, art('CUBDIS0000047', true))).toBe(true)   // misma etapa, otra línea
    expect(requiereLote(t('lavado_pintura'), cuba, art('CUBDIS0000047', true))).toBe(false)
  })

  it('si SAP no dice qué sector lo fabrica, se pide en cualquier etapa', () => {
    expect(requiereLote(t('corte_conformado'), of('TAPIDF0000001'), art('TAPIDF0000001', true))).toBe(true)
  })

  it('sin datos del artículo (vista sin correr, o no llegó): no se bloquea al operario', () => {
    expect(requiereLote(t('bob_dist_at'), of('BOBALT0000178'), undefined)).toBe(false)
    expect(requiereLote(t('bob_dist_at'), of('BOBALT0000178'), art('OTRO', true))).toBe(false)
  })
})

describe('validación del lote', () => {
  it('limpia espacios y exige algo', () => {
    expect(validarLote('  L-2026 / 45  ')).toEqual({ ok: true, lote: 'L-2026 / 45' })
    expect(validarLote('A   B')).toEqual({ ok: true, lote: 'A B' })
    expect(validarLote('   ').ok).toBe(false)
  })

  it('no más de 36 caracteres (límite de SAP)', () => {
    expect(validarLote('x'.repeat(MAX_LOTE)).ok).toBe(true)
    expect(validarLote('x'.repeat(MAX_LOTE + 1)).ok).toBe(false)
  })
})

describe('sincronización', () => {
  const base = tareaToRow({
    id: 'a', sectorId: 'bob_dist_at', maquinaId: 'm', modelo: 'x', semana: '2026-W49', prioridad: 1,
    estado: 'finalizada', tiempoEstandarMin: 60, paradas: [],
  } as Tarea)

  it('una tarea sin lote no manda la columna (sigue subiendo aunque falte el SQL v2.70)', () => {
    expect(base).not.toHaveProperty('lote_producido')
  })

  it('con lote, la manda y vuelve igual', () => {
    const fila = tareaToRow({ ...tareaFromRow(base), loteProducido: 'L-45' })
    expect(fila).toHaveProperty('lote_producido', 'L-45')
    expect(tareaFromRow(fila).loteProducido).toBe('L-45')
  })

  it('la fila de artículos se lee bien', () => {
    expect(articuloSapFromRow({ id: 'BOBALT0000178', item_name: 'Bobina AT', item_type: 'SE', uom: 'Unidad', maneja_lote: true }))
      .toEqual({ id: 'BOBALT0000178', nombre: 'Bobina AT', tipo: 'SE', uom: 'Unidad', manejaLote: true })
  })
})
