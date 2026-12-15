import { describe, expect, it } from 'vitest'
import type { DespachoTrafo, TareaLaboratorio } from '../../types'
import { idDespachoDeLab } from '../../types'
import { despachoDeAprobacion } from '../labDespacho'

// v2.79 — Laboratorio simple: lo que genera un APROBADO.
const AHORA = '2026-12-15T12:00:00.000Z'

const ficha = (p: Partial<TareaLaboratorio> = {}): TareaLaboratorio => ({
  id: 'lab1', modelo: 'TTD 315/13', cliente: 'EPE', nroSerie: '24610', ot: 'OF-100',
  linea: 'distribucion', estado: 'pendiente', creada: '2026-12-14T10:00:00.000Z', ...p,
})

const desp = (p: Partial<DespachoTrafo>): DespachoTrafo => ({
  id: 'd-x', ot: 'OF-9', cliente: 'Otro', nroSerie: '24610', numerosSerie: ['24610'],
  linea: 'distribucion', fechaIngreso: '2026-11-01T10:00:00.000Z', estado: 'esperando_embalaje',
  creada: '2026-11-01T10:00:00.000Z', ...p,
} as DespachoTrafo)

describe('despacho de un trafo aprobado', () => {
  it('id derivado de la ficha: repetir la acción no duplica', () => {
    const { despacho } = despachoDeAprobacion(ficha(), '24610', [], [], AHORA, 'laboratorio')
    expect(despacho.id).toBe(idDespachoDeLab('lab1'))
    expect(despacho.laboratorioId).toBe('lab1')
    expect(despacho.estado).toBe('esperando_embalaje')
    expect(despacho.nroSerie).toBe('24610')
    expect(despacho.numerosSerie).toEqual(['24610'])
    expect(despacho.cliente).toBe('EPE')
    expect(despacho.creadaPor).toBe('laboratorio')
  })

  it('sin cliente va a Stock', () => {
    expect(despachoDeAprobacion(ficha({ cliente: undefined }), '1', [], [], AHORA).despacho.cliente).toBe('Stock')
  })

  it('serie que ya está en planta: se libera igual pero avisa y queda anotado', () => {
    const r = despachoDeAprobacion(ficha(), '24610', [], [desp({ estado: 'esperando_embalaje' })], AHORA)
    expect(r.aviso).toMatch(/YA EXISTE/)
    expect(r.despacho.observaciones).toMatch(/SERIE DUPLICADA/)
  })

  it('serie que ya se entregó antes: segunda vuelta, despacho nuevo', () => {
    const r = despachoDeAprobacion(ficha(), '24610', [], [desp({ estado: 'entregado', entregadaEn: '2025-05-01T10:00:00.000Z' })], AHORA)
    expect(r.aviso).toMatch(/ya se había entregado/)
    expect(r.despacho.observaciones).toMatch(/2ª vuelta/)
  })

  it('serie nueva: sin aviso', () => {
    const r = despachoDeAprobacion(ficha(), '99999', [], [desp({})], AHORA)
    expect(r.aviso).toBeUndefined()
    expect(r.despacho.observaciones).toBeUndefined()
  })

  it('una ficha vieja con PDF ya subido no lo pierde', () => {
    const r = despachoDeAprobacion(ficha({ protocoloPath: 'p/1.pdf', protocoloNombre: '1.pdf' }), '1', [], [], AHORA)
    expect(r.despacho.protocoloPath).toBe('p/1.pdf')
  })
})
