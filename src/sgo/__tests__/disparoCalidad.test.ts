import { beforeEach, describe, expect, it, vi } from 'vitest'

// v2.85 — Un No en una planilla de calidad NO abre SGO solo. Se prueba la
// conciliación (corre al abrir Retrabajos) y el retrabajo del encargado.
const est = vi.hoisted(() => ({ tareas: [] as any[], controles: [] as any[], eventos: [] as any[] }))

vi.mock('../../db/dexie', () => ({
  db: {
    tareas: { toArray: async () => est.tareas },
    laboratorio: { toArray: async () => [] },
    maquinas: { get: async () => undefined },
    usuarios: { get: async () => undefined },
    controlesCalidad: { get: async (id: string) => est.controles.find((c) => c.id === id) },
    eventosSGO: { where: () => ({ equals: (id: string) => ({ toArray: async () => est.eventos.filter((e) => e.tareaId === id) }) }) },
  },
}))
vi.mock('../../sync/syncEngine', () => ({
  guardarEventoSGO: async (e: any) => { est.eventos.push(e) },
  guardarTarea: async () => {},
  guardarControlCalidad: async (c: any) => { est.controles = [...est.controles.filter((x) => x.id !== c.id), c] },
}))

import { conciliarInvestigacionesRetrabajo } from '../integraciones'
import { crearRetrabajo } from '../../calidad/crearRetrabajo'

const tarea = (p: any = {}) => ({
  id: 't1', sectorId: 'montaje_pa_rural', maquinaId: 'm1', modelo: 'TBR 10/33', estado: 'finalizada', paradas: [],
  finReal: '2026-12-22T15:00:00.000Z', calidadOk: false,
  defecto: 'Control de calidad (R.I.T. 8.5.1/27): 4.1.4 a Conmutador — no lleva', ...p,
})
const asignacion = { maquinaId: 'm1', estandarMin: 60 }

beforeEach(() => { est.tareas = []; est.controles = []; est.eventos = [] })

describe('disparo automático a SGO', () => {
  it('la conciliación no crea nada por un No de planilla', async () => {
    est.tareas = [tarea()]
    await conciliarInvestigacionesRetrabajo('lara')
    expect(est.eventos).toHaveLength(0)
  })
  it('un defecto de un sector sin planilla sigue como siempre', async () => {
    est.tareas = [tarea({ sectorId: 'bob_dist_at', defecto: 'Capa irregular' })]
    await conciliarInvestigacionesRetrabajo('lara')
    expect(est.eventos).toHaveLength(1)
  })
  it('el encargado abre SGO solo con lo que eligió', async () => {
    const control: any = { id: 'cc_t1', datos: { circuito_no: 'encargado' }, respuestas: {}, validadoEn: 'x' }
    await crearRetrabajo({ origen: tarea() as any, motivo: '4.1.11 Soldadura en BT (fría)', usuario: 'bender.omar', control, asignacion })
    await vi.waitFor(() => expect(est.eventos).toHaveLength(1))
    expect(est.eventos[0].descripcion).toContain('4.1.11')
    expect(est.eventos[0].descripcion).not.toContain('4.1.4 a')
    expect(est.controles[0]).toMatchObject({ validadoEn: 'x', retrabajoPor: 'bender.omar' })
  })
  it('una planilla anterior (SGO ya se abrió solo) no duplica el expediente', async () => {
    const control: any = { id: 'cc_t1', datos: {}, respuestas: {} }
    await crearRetrabajo({ origen: tarea() as any, motivo: 'x', usuario: 'bender.omar', control, asignacion })
    await new Promise((r) => setTimeout(r, 20))
    expect(est.eventos).toHaveLength(0)
  })
})
