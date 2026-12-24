import { afterEach, describe, expect, it } from 'vitest'
import type { Tarea } from '../../types'
import {
  calcularTiempoProductivo, cierrePanol, horarioEstandar, jornadaEspecialDe, minutosLaborablesEntre, minutosLaboralesLogistica,
  proximoInstanteLaborable, setFeriados, setJornadasEspeciales, sumarMinutosLaborables, tramosLaborables, aperturaDelDia,
} from '../calendario'
import { programar } from '../programacion'
import { metricasTarea, paretoDemoras } from '../kpi'
import { minutosDeTurno } from '../oee'
import { feriadoFromRow, feriadoToRow } from '../../sync/mappers'

// Jueves 24/12/2026 hasta las 11:00 · viernes 25/12 feriado · lunes 28/12 normal.
const L = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString()
const dia = (d: number) => new Date(2026, 11, d, 12)
const cargar = () => { setFeriados(['2026-12-25']); setJornadasEspeciales([{ fecha: '2026-12-24', desde: '07:00', hasta: '11:00' }]) }
afterEach(() => { setFeriados([]); setJornadasEspeciales([]) })

const tarea = (o: Partial<Tarea>): Tarea => ({
  id: 't', tipo: 'fabricacion', sectorId: 'bob_dist_at', maquinaId: 'm1', operarioId: 'o1', modelo: 'X', semana: '2026-W52',
  prioridad: 1, estado: 'pendiente', tiempoEstandarMin: 120, paradas: [], ...o,
} as Tarea)

describe('jornada especial 24/12 de 07:00 a 11:00', () => {
  it('sin nada cargado, el 24/12 es un día normal', () => {
    expect(calcularTiempoProductivo(L(24, 0), L(25, 0))).toBe(525)
    expect(jornadaEspecialDe(dia(24))).toBeUndefined()
  })
  it('solo esa franja es productiva; los días de al lado no cambian', () => {
    const antes = [22, 23, 28, 29].map((d) => [tramosLaborables(dia(d)), calcularTiempoProductivo(L(d, 0), L(d, 23))])
    cargar()
    expect(tramosLaborables(dia(24))).toEqual([{ iniMin: 420, finMin: 660 }])
    expect(calcularTiempoProductivo(L(24, 0), L(25, 0))).toBe(240)
    expect([22, 23, 28, 29].map((d) => [tramosLaborables(dia(d)), calcularTiempoProductivo(L(d, 0), L(d, 23))])).toEqual(antes)
  })
  it('un feriado completo sigue cerrado todo el día', () => {
    cargar()
    expect(tramosLaborables(dia(25))).toEqual([])
    expect(calcularTiempoProductivo(L(25, 0), L(26, 0))).toBe(0)
  })
  it('agendar después de las 11:00 cae el lunes 28', () => {
    cargar()
    expect(proximoInstanteLaborable(L(24, 11), 'A', 0)).toBe(L(28, 7))
    expect(proximoInstanteLaborable(L(24, 14), 'A', 0)).toBe(L(28, 7))
    expect(sumarMinutosLaborables(L(24, 10), 120, 'A', 0)).toBe(L(28, 8))
  })
  it('la cascada del Gantt no extiende tareas fuera de la franja', () => {
    cargar()
    const p = programar([
      tarea({ id: 'a', creada: L(20, 8), tiempoEstandarMin: 180 }),
      tarea({ id: 'b', creada: L(20, 9), tiempoEstandarMin: 120 }),
    ], L(24, 7))
    expect(p.get('a')).toMatchObject({ startISO: L(24, 7), endISO: L(24, 10) })
    expect(p.get('b')).toMatchObject({ startISO: L(24, 10), endISO: L(28, 8) })
  })
  it('una tarea abierta y una parada abierta dejan de sumar a las 11:00', () => {
    cargar()
    const t = tarea({ estado: 'pausada', inicioReal: L(24, 8), paradas: [{ id: 'p', tareaId: 't', causa: 'espera_alambre', inicio: L(24, 10) }] })
    for (const hasta of [L(24, 11), L(24, 15), L(27, 12), L(28, 7)]) {
      const m = metricasTarea(t, hasta)
      expect([m.real, m.justificada]).toEqual([180, 60])
    }
    expect(metricasTarea(t, L(28, 8)).justificada).toBe(120)
  })
  it('Pareto y turno disponible cuentan solo la franja', () => {
    cargar()
    const t = tarea({ estado: 'finalizada', inicioReal: L(24, 8), finReal: L(28, 8), paradas: [{ id: 'p', tareaId: 't', causa: 'espera_alambre', inicio: L(24, 10), fin: L(28, 7, 30) }] })
    expect(paretoDemoras([t])[0].minutos).toBe(90)
    expect(minutosDeTurno({ desdeISO: L(24, 0), hastaISO: L(25, 0) })).toBe(240)
  })
  it('pañol: también cierra a las 11:00; el resto de los días igual', () => {
    const normal = minutosLaboralesLogistica(L(23, 0), L(24, 0))
    cargar()
    expect(minutosLaboralesLogistica(L(24, 0), L(25, 0))).toBe(240)
    expect(cierrePanol(dia(24))).toBe(660)
    expect(minutosLaboralesLogistica(L(23, 0), L(24, 0))).toBe(normal)
  })
})

describe('v2.90: pañol con el mismo horario que producción', () => {
  it('un feriado completo no suma; los días normales siguen en 9 h (vie 8 h)', () => {
    expect(minutosLaboralesLogistica(L(25, 0), L(26, 0))).toBe(480)
    cargar()
    expect(minutosLaboralesLogistica(L(25, 0), L(25, 23))).toBe(0)
    expect(minutosLaboralesLogistica(L(23, 0), L(24, 0))).toBe(540)
    // Pedido del 24 a las 10:00 resuelto el lunes 28 a las 08:00: 1 h + 1 h.
    expect(minutosLaboralesLogistica(L(24, 10), L(28, 8))).toBe(120)
  })
  it('sábado de devolución: cuenta si se trabajó ese día, no si solo quedó abierto', () => {
    expect(minutosLaboralesLogistica(L(26, 6), L(26, 10))).toBe(240)
    expect(minutosLaboralesLogistica(L(25, 14), L(28, 8))).toBe(120)
    expect(minutosLaboralesLogistica(L(19, 8), L(19, 12))).toBe(0) // sábado común
  })
})

describe('bordes', () => {
  it('abre antes de lo normal si se carga así, y descuenta el almuerzo si la franja lo cruza', () => {
    setJornadasEspeciales([{ fecha: '2026-12-31', desde: '06:00', hasta: '13:00' }])
    expect(tramosLaborables(dia(31))).toEqual([{ iniMin: 360, finMin: 720 }, { iniMin: 750, finMin: 780 }])
    expect(minutosLaborablesEntre(L(31, 0), L(31, 23), 'A', 0, true)).toBe(420)
    expect(aperturaDelDia(L(31, 9))).toBe(L(31, 6))
  })
  it('no abre un fin de semana, y un dato inválido se ignora', () => {
    setJornadasEspeciales([{ fecha: '2026-12-20', desde: '07:00', hasta: '11:00' }, { fecha: '2026-12-22', desde: '11:00', hasta: '07:00' }])
    expect(tramosLaborables(dia(20))).toEqual([])
    expect(calcularTiempoProductivo(L(22, 0), L(23, 0))).toBe(525)
  })
  it('horario estándar para autocompletar', () => {
    expect(horarioEstandar(dia(24))).toEqual({ desde: '07:00', hasta: '16:00' })
    expect(horarioEstandar(dia(20))).toBeNull()
  })
})

describe('ida y vuelta con la base', () => {
  const base = { id: '2026-12-24', fecha: '2026-12-24', descripcion: null, actualizado_en: 'x' }
  it('Postgres devuelve HH:MM:SS y se guarda HH:MM', () => {
    const f = feriadoFromRow({ ...base, es_jornada_reducida: true, hora_desde: '07:00:00', hora_hasta: '11:00:00' })
    expect(f).toMatchObject({ esJornadaReducida: true, horaDesde: '07:00', horaHasta: '11:00' })
    expect(feriadoToRow(f)).toMatchObject({ es_jornada_reducida: true, hora_desde: '07:00', hora_hasta: '11:00' })
  })
  it('un feriado de siempre no manda columnas nuevas; pasar de especial a completo limpia las horas', () => {
    expect(feriadoToRow(feriadoFromRow(base))).not.toHaveProperty('es_jornada_reducida')
    expect(feriadoToRow({ id: 'a', fecha: 'a', actualizado: 'x', esJornadaReducida: false })).toMatchObject({ es_jornada_reducida: false, hora_desde: null, hora_hasta: null })
  })
})
