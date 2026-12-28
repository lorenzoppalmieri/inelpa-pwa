import { beforeEach, describe, expect, it, vi } from 'vitest'

// v2.85 — Un No en una planilla de calidad NO abre SGO solo.
// v2.91 — Los retrabajos pasan primero por el encargado. Se prueba la
// conciliación (corre al abrir Retrabajos en SGO) y "mandar a corregir".
const est = vi.hoisted(() => ({ tareas: [] as any[], controles: [] as any[], eventos: [] as any[] }))

vi.mock('../../db/dexie', () => ({
  db: {
    tareas: { toArray: async () => est.tareas },
    laboratorio: { toArray: async () => [] },
    maquinas: { get: async () => ({ nombre: 'Puesto 1' }) },
    usuarios: { get: async () => ({ nombre: 'Tamagna' }) },
    controlesCalidad: { get: async (id: string) => est.controles.find((c) => c.id === id) },
    eventosSGO: {
      where: (k: string) => ({
        equals: (id: string) => ({ toArray: async () => est.eventos.filter((e) => e[k] === id), first: async () => est.eventos.find((e) => e[k] === id) }),
      }),
    },
  },
}))
vi.mock('../../sync/syncEngine', () => ({
  guardarEventoSGO: async (e: any) => { est.eventos.push(e) },
  guardarTarea: async (t: any) => { est.tareas = [...est.tareas.filter((x) => x.id !== t.id), t] },
  guardarControlCalidad: async (c: any) => { est.controles = [...est.controles.filter((x) => x.id !== c.id), c] },
}))

import { conciliarInvestigacionesRetrabajo } from '../integraciones'
import { crearRetrabajo } from '../../calidad/crearRetrabajo'

const tarea = (p: any = {}) => ({
  id: 't1', sectorId: 'montaje_pa_rural', maquinaId: 'm1', operarioId: 'o1', modelo: 'TBR 10/33', estado: 'finalizada', paradas: [],
  finReal: '2026-12-22T15:00:00.000Z', calidadOk: false,
  defecto: 'Control de calidad (R.I.T. 8.5.1/27): 4.1.4 a Conmutador — no lleva', ...p,
})
const asignacion = { maquinaId: 'm1', estandarMin: 60 }
const NUEVO = '2026-12-28T15:00:00.000Z'

beforeEach(() => { est.tareas = []; est.controles = []; est.eventos = [] })

describe('disparo automático a SGO', () => {
  it('la conciliación no crea nada por un No de planilla', async () => {
    est.tareas = [tarea()]
    await conciliarInvestigacionesRetrabajo('lara')
    expect(est.eventos).toHaveLength(0)
  })
  it('lo anterior al circuito nuevo sigue como estaba', async () => {
    est.tareas = [tarea({ sectorId: 'bob_dist_at', defecto: 'Capa irregular' })]
    await conciliarInvestigacionesRetrabajo('lara')
    expect(est.eventos).toHaveLength(1)
  })
  it('v2.91: ni la parada de retrabajo ni el defecto sin planilla se abren solos', async () => {
    est.tareas = [
      tarea({ sectorId: 'bob_dist_at', defecto: 'Capa irregular', finReal: NUEVO }),
      tarea({ id: 't2', calidadOk: true, defecto: undefined, finReal: NUEVO, paradas: [{ id: 'p', tareaId: 't2', causa: 'retrabajo', inicio: NUEVO, fin: NUEVO }] }),
    ]
    await conciliarInvestigacionesRetrabajo('lara')
    expect(est.eventos).toHaveLength(0)
  })
})

describe('el encargado manda a corregir', () => {
  it('por un No de la planilla del operario: tarea de corrección y nada en SGO', async () => {
    const control: any = { id: 'cc_t1', datos: { circuito_no: 'encargado' }, respuestas: {}, itemsNo: 1, validadoEn: 'x' }
    await crearRetrabajo({ origen: tarea() as any, motivo: '4.1.11 Soldadura en BT (fría)', usuario: 'bender.omar', control, asignacion })
    expect(est.eventos).toHaveLength(0)
    expect(est.controles).toHaveLength(1)
    expect(est.controles[0]).toMatchObject({ id: 'cc_t1', validadoEn: 'x', retrabajoPor: 'bender.omar' })
    expect(est.tareas[0].tipo).toBe('reparacion')
  })
  it('detectado por él en una pieza terminada: queda en Retrabajos hasta que la cierre', async () => {
    await crearRetrabajo({ origen: tarea({ calidadOk: true, defecto: undefined }) as any, motivo: 'pata torcida', usuario: 'bender.omar', asignacion })
    expect(est.eventos).toHaveLength(0)
    expect(est.controles[0]).toMatchObject({ formulario: 'retrabajo', datos: { origen: 'tarea', estado: 'abierto', comentario: 'pata torcida', operario: 'Tamagna', maquina: 'Puesto 1', tarea_rep: est.tareas[0].id } })
  })
})
