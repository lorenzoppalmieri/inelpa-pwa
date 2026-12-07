import { describe, expect, it } from 'vitest'
import type { OrdenProduccion, Tarea } from '../../types'
import { SIN_PADRE, gruposReparto, ofPadreDe, pendienteDeReparto, type OfSap } from '../arbolOF'

// ============================================================
// v2.69 — Reparto de OF de SAP por transformador. Estructura real de
// INELPA-TEST: la OF 304 (TTD) con 3 hijas; la OF 300 con 1 hija (BOBALT).
// ============================================================
const of = (id: string, docEntry: number, itemCode: string, over: Partial<OrdenProduccion> = {}): OfSap => ({
  id, nroOrden: String(docEntry), modelo: itemCode, material: 'cobre', linea: 'distribucion', cantidad: 1,
  fechaEntrega: '2026-12-10', origen: 'sap', sapDocEntry: docEntry, itemCode, ...over,
} as OfSap)

let n = 0
const tarea = (o: OfSap, sectorId: Tarea['sectorId'], cantidad?: number): Tarea => ({
  id: `t${++n}`, ordenId: o.id, componenteCodigo: o.itemCode, cantidad, sectorId, estado: 'pendiente',
  maquinaId: 'm', modelo: o.modelo, semana: '2026-W49', prioridad: 1, tiempoEstandarMin: 60, paradas: [],
} as Tarea)

const trafo = of('pt', 518, 'TTD13V0000002', { fechaEntrega: '2026-12-05' })
const bobAT = of('bat', 519, 'BOBALT0000110', { sapParentDocEntry: 518, cantidad: 3 })
const cuba = of('cub', 520, 'CUBDIS0000047', { sapParentDocEntry: 518 })
const pa = of('pa', 521, 'PARDIS0000011', { sapParentDocEntry: 518 })
const otroTrafo = of('pt2', 514, 'TTD13V0000001', { fechaEntrega: '2026-12-20' })
const hijaOtro = of('bat2', 515, 'BOBALT0000110', { sapParentDocEntry: 514 })
const tanqueStock = of('tan', 530, 'TANDIS0000011')                          // sin padre (stock)
const hijaHuerfana = of('bbt', 531, 'BOBBAJ0000109', { sapParentDocEntry: 9999 }) // la padre no llegó
const manual = { id: 'man', nroOrden: 'OF-100', modelo: 'TTD 16/13', material: 'cobre', linea: 'distribucion', cantidad: 1, fechaEntrega: '' } as OrdenProduccion

const ORDENES: OrdenProduccion[] = [otroTrafo, hijaOtro, trafo, bobAT, cuba, pa, tanqueStock, hijaHuerfana, manual]

describe('grupos de reparto', () => {
  it('una fila por transformador con sus hijas en orden de fabricación, y la padre al final (Montaje PO)', () => {
    const g = gruposReparto(ORDENES, [])
    expect(g.map((x) => x.id)).toEqual(['pt', 'pt2', SIN_PADRE])         // primero el que se entrega antes
    expect(g[0].items.map((i) => i.orden.id)).toEqual(['bat', 'cub', 'pa', 'pt'])
    expect(g[0].items.map((i) => i.nivel)).toEqual([1, 1, 1, 0])
    expect(g[0].items.map((i) => i.sectorSugerido)).toEqual(['bob_dist_at', 'soldadura_dist', 'montaje_pa_dist', 'montaje_po_dist'])
  })

  it('las OF sin padre (stock, compartidas, o la padre no llegó) van a un grupo propio; las manuales no participan', () => {
    const sueltas = gruposReparto(ORDENES, []).find((x) => x.id === SIN_PADRE)!
    expect(sueltas.items.map((i) => i.orden.id).sort()).toEqual(['bbt', 'tan'])
    expect(gruposReparto(ORDENES, []).flatMap((x) => x.items).some((i) => i.orden.id === 'man')).toBe(false)
  })

  it('lo que se va repartiendo baja el pendiente; repartido entero queda en 0', () => {
    const tareas = [tarea(bobAT, 'bob_dist_at', 2), tarea(cuba, 'soldadura_dist', 1)]
    const g = gruposReparto(ORDENES, tareas)[0]
    const porId = new Map(g.items.map((i) => [i.orden.id, i]))
    expect(porId.get('bat')).toMatchObject({ total: 3, asignado: 2, pendiente: 1 })
    expect(porId.get('cub')?.pendiente).toBe(0)
    expect(g.pendientes).toBe(3)    // bobina (1 más), parte activa y el transformador
  })

  it('pintar la cuba no cuenta como repartirla (otra etapa)', () => {
    expect(pendienteDeReparto(cuba, [tarea(cuba, 'lavado_pintura', 1)]).pendiente).toBe(1)
  })

  it('sin sector conocido cuenta la etapa con más asignado', () => {
    const fase = of('idf', 540, 'TAPIDF0000001', { cantidad: 7 })
    const r = pendienteDeReparto(fase, [tarea(fase, 'corte_conformado', 4), tarea(fase, 'lavado_pintura', 2)])
    expect(r.sectorSugerido).toBeUndefined()
    expect(r).toMatchObject({ asignado: 4, pendiente: 3 })
  })

  it('un vínculo circular no cuelga la pantalla', () => {
    const a = of('a', 1, 'BOBALT0000001', { sapParentDocEntry: 2 })
    const b = of('b', 2, 'BOBBAJ0000001', { sapParentDocEntry: 1 })
    expect(() => gruposReparto([a, b], [])).not.toThrow()
  })
})

describe('OF padre de una tarea (trazabilidad)', () => {
  it('devuelve el transformador de una hija; nada para la padre, una suelta o una manual', () => {
    expect(ofPadreDe(cuba, ORDENES)?.id).toBe('pt')
    expect(ofPadreDe(trafo, ORDENES)).toBeUndefined()
    expect(ofPadreDe(tanqueStock, ORDENES)).toBeUndefined()
    expect(ofPadreDe(hijaHuerfana, ORDENES)).toBeUndefined()
    expect(ofPadreDe(manual, ORDENES)).toBeUndefined()
  })

  it('sube hasta la raíz si hay más de un nivel', () => {
    const bt = of('bt', 600, 'BOBBAJ0000172', { sapParentDocEntry: 519 })   // BT dentro de la AT
    expect(ofPadreDe(bt, [...ORDENES, bt])?.id).toBe('pt')
  })
})

describe('v2.74: OF en kg / metros', () => {
  it('lo repartido con decimales deja el pendiente en 0 exacto (sin 1e-13)', () => {
    const malla = of('kg', 546, 'ZZSINSECTOR001', { cantidad: 310.72, sapUom: 'Kilogramos' })
    const t1 = { ...tarea(malla, 'corte_conformado', 100.5) }
    const t2 = { ...tarea(malla, 'corte_conformado', 210.22) }
    const p = pendienteDeReparto(malla, [t1, t2])
    expect(p.pendiente).toBe(0)
  })
})
