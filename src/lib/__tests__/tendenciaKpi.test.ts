import { describe, expect, it } from 'vitest'
import type { Tarea } from '../../types'
import { calcularOEE } from '../kpi'
import { partirVentana, pasoPara, tendenciaKpi } from '../tendenciaKpi'

const L = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).toISOString()
const v = (a: string, b: string) => ({ desde: a, hasta: b })
const t = (id: string, ini: string, fin: string, p: Partial<Tarea> = {}): Tarea => ({
  id, tipo: 'fabricacion', sectorId: 'bob_dist_at', maquinaId: 'm', modelo: 'X', semana: '', prioridad: 1, estado: 'finalizada',
  tiempoEstandarMin: 60, paradas: [], inicioReal: ini, finReal: fin, ...p,
} as Tarea)

describe('tramos del período', () => {
  it('por día, semana o mes según el largo', () => {
    expect(pasoPara(v(L(2026, 12, 1), L(2026, 12, 8)))).toBe('dia')
    expect(pasoPara(v(L(2026, 12, 1), L(2027, 1, 1)))).toBe('semana')
    expect(pasoPara(v(L(2026, 1, 1), L(2027, 1, 1)))).toBe('mes')
  })
  it('las semanas arrancan el lunes, no se pisan y no pasan de hoy', () => {
    const tr = partirVentana(v(L(2026, 12, 1), L(2027, 1, 1)), new Date(2026, 11, 16, 10))
    expect(tr.map((x) => x.label)).toEqual(['01/12', '07/12', '14/12'])
    for (let i = 1; i < tr.length; i++) expect(tr[i].desde).toBe(tr[i - 1].hasta)
    expect(tr[2].hasta).toBe(L(2026, 12, 16, 10))
  })
})

describe('tendencia', () => {
  const ventana = v(L(2026, 12, 1), L(2027, 1, 1))
  const ahora = new Date(2026, 11, 22)
  const tareas = [
    t('a', L(2026, 12, 1, 8), L(2026, 12, 1, 10)),
    t('b', L(2026, 12, 9, 8), L(2026, 12, 9, 9)),
    t('rep', L(2026, 12, 15, 8), L(2026, 12, 15, 9), { tipo: 'reparacion' }),
    t('abierta', L(2026, 12, 15, 8), L(2026, 12, 15, 9), { estado: 'en_proceso', finReal: undefined }),
  ]
  it('cada punto es el OEE de siempre sobre su tramo; sin datos no dibuja un 0', () => {
    const p = tendenciaKpi(tareas, ventana, ahora)
    expect(p.map((x) => [x.label, x.terminadas])).toEqual([['01/12', 1], ['07/12', 1]])
    expect(p[0].oee).toBeCloseTo(calcularOEE([tareas[0]], p[0]).oee)
    expect(p[1].oee!).toBeGreaterThan(p[0].oee!)
  })
  it('sumando los tramos dan todas las terminadas', () => {
    expect(tendenciaKpi(tareas, ventana, ahora).reduce((s, x) => s + x.terminadas, 0)).toBe(2)
  })
})
