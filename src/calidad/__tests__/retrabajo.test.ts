import { describe, expect, it } from 'vitest'
import type { Tarea } from '../../types'
import { armarTareaRetrabajo, motivoDesdeNoItems } from '../retrabajo'
import { controlCalidadFromRow, controlCalidadToRow, porValidar, type ControlCalidad } from '../controles'

// v2.82 — "Retrabajo" del encargado.

const origen: Tarea = {
  id: 't-cuba', tipo: 'fabricacion', sectorId: 'soldadura_dist', maquinaId: 'box-3', operarioId: 'op-juan',
  modelo: 'TTD 315/13', nroTransformador: '24610', cliente: 'EPE', semana: '2026-W51', prioridad: 3,
  estado: 'finalizada', tiempoEstandarMin: 240, paradas: [], finReal: '2026-12-15T15:00:00.000Z',
} as Tarea

describe('la tarea de retrabajo', () => {
  const ahora = new Date('2026-12-16T10:00:00.000Z')
  const t = armarTareaRetrabajo(origen, '  rehacer costura de la tapa  ', { operarioId: 'op-juan', maquinaId: 'box-3', estandarMin: 45 }, 'herreria', 'Juan Pérez', ahora)

  it('es una reparación para quien la fabricó, en su sector y estación', () => {
    expect(t.tipo).toBe('reparacion')
    expect(t.sectorId).toBe('soldadura_dist')
    expect(t.maquinaId).toBe('box-3')
    expect(t.operarioId).toBe('op-juan')
    expect(t.estado).toBe('pendiente')
    expect(t.prioridad).toBe(1)
    expect(t.tiempoEstandarMin).toBe(45)
  })
  it('el título es lo que hay que corregir; la nota dice de qué pieza viene', () => {
    expect(t.modelo).toBe('Retrabajo: rehacer costura de la tapa')
    expect(t.notas).toMatch(/TTD 315\/13/)
    expect(t.notas).toMatch(/N° 24610/)
    expect(t.notas).toMatch(/Juan Pérez/)
    expect(t.notas).toMatch(/indicado por herreria/)
    expect(t.nroTransformador).toBe('24610')
  })
  it('id nuevo y no toca la tarea original', () => {
    expect(t.id).not.toBe(origen.id)
    expect(origen.estado).toBe('finalizada')
  })
  it('se puede dejar sin colaborador', () => {
    const s = armarTareaRetrabajo(origen, 'x', { maquinaId: 'box-1', estandarMin: 0 }, 'u', undefined, ahora)
    expect(s.operarioId).toBeUndefined()
    expect(s.tiempoEstandarMin).toBe(1)
  })
})

describe('desde una planilla', () => {
  it('el motivo sugerido sale de los No', () => {
    expect(motivoDesdeNoItems([{ cod: '4.2.4', texto: 'Costuras en general', obs: 'poros' }, { cod: '4.2.12', texto: 'Hermeticidad.' }]))
      .toBe('4.2.4 Costuras en general (poros); 4.2.12 Hermeticidad.')
  })
  const c: ControlCalidad = {
    id: 'cc_t-cuba', formulario: 'herr_cuba', rit: 'R.I.T. 8.5.1/28', version: '04', tareaId: 't-cuba', sectorId: 'soldadura_dist',
    respuestas: {}, datos: {}, resultado: 'con_no', itemsNo: 1, actualizado: '2026-12-15T15:00:00.000Z',
  }
  it('mandarla a retrabajo la saca de "Por validar"', () => {
    expect(porValidar(c)).toBe(true)
    expect(porValidar({ ...c, retrabajoEn: '2026-12-16T10:00:00.000Z' })).toBe(false)
  })
  it('las columnas de retrabajo solo viajan si hay retrabajo (base sin el SQL v2.82 sigue andando)', () => {
    expect('retrabajo_en' in controlCalidadToRow(c)).toBe(false)
    const con = { ...c, retrabajoTareaId: 'r1', retrabajoPor: 'herreria', retrabajoEn: '2026-12-16T10:00:00.000Z', retrabajoMotivo: 'poros' }
    expect(controlCalidadToRow(con).retrabajo_tarea_id).toBe('r1')
    expect(controlCalidadFromRow(controlCalidadToRow(con))).toEqual(con)
  })
})
