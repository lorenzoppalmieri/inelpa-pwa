import { afterEach, describe, expect, it } from 'vitest'
import { calcularIndicador, fmtRatio, fraccionTurnoHoy, limitesDelMes, tonoRatio } from '../competir'
import { setFeriados } from '../calendario'

// Hora local (el sandbox y las tablets corren en hora local).
const D = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min)

afterEach(() => setFeriados([]))

describe('días hábiles y fracción del turno', () => {
  it('diciembre 2026 tiene 23 días hábiles sin feriados cargados', () => {
    const r = calcularIndicador(0, 81, D(2026, 12, 31, 18))
    expect(r.habilesMes).toBe(23)
    expect(r.habilesTranscurridos).toBe(23)
  })

  it('un feriado cargado resta un día hábil', () => {
    setFeriados(['2026-12-08', '2026-12-25'])
    expect(calcularIndicador(0, 81, D(2026, 12, 31, 18)).habilesMes).toBe(21)
  })

  it('la fracción del turno: 07:00 = 0, 11:30 = 0,5 (lun), 16:00 = 1', () => {
    expect(fraccionTurnoHoy(D(2026, 12, 14, 7))).toBe(0)
    expect(fraccionTurnoHoy(D(2026, 12, 14, 11, 30))).toBeCloseTo(0.5)
    expect(fraccionTurnoHoy(D(2026, 12, 14, 16))).toBe(1)
    expect(fraccionTurnoHoy(D(2026, 12, 18, 11))).toBeCloseTo(0.5) // viernes cierra 15:00
    expect(fraccionTurnoHoy(D(2026, 12, 13, 11))).toBe(0)           // domingo
  })

  it('límites del mes', () => {
    expect(limitesDelMes(D(2026, 2, 10))).toEqual({ desde: '2026-02-01', hastaExcl: '2026-03-01', ultimo: '2026-02-28' })
  })
})

describe('proyección y prorrateo (nunca mezclar mes contra anual)', () => {
  it('a mitad del día 1 todavía no proyecta', () => {
    // martes 1/12/2026 a las 11:30 -> 0,5 día hábil
    const r = calcularIndicador(3, 81, D(2026, 12, 1, 11, 30))
    expect(r.habilesTranscurridos).toBeCloseTo(0.5)
    expect(r.ratioActual).toBeNull()
  })

  it('ritmo constante de 1/18 da 1/18 en cualquier punto del mes', () => {
    const ahora = D(2026, 12, 14, 7) // lunes 14, arranque del turno: 9 hábiles completos
    const base = calcularIndicador(0, 81, ahora)
    expect(base.habilesTranscurridos).toBe(9)
    // Lo que haría 1/18 en esos 9 días, redondeado para que sea un conteo real.
    const enc = Math.round(base.partidaALaFecha)
    const r = calcularIndicador(enc, 81, ahora)
    expect(r.ratioActual!).toBeGreaterThan(17.5)
    expect(r.ratioActual!).toBeLessThan(18.5)
  })

  it('la meta de la competencia se prorratea: mes entero = 42 × 81 × hábiles del mes / hábiles del año', () => {
    const r = calcularIndicador(0, 81, D(2026, 12, 31, 18))
    expect(r.metaMes).toBeCloseTo((42 * 81 * r.habilesMes) / r.habilesAnio)
    // la suma de los 12 meses tiene que dar el anual: 42 × 81 = 3402
    let total = 0
    for (let m = 1; m <= 12; m++) total += calcularIndicador(0, 81, D(2026, m, 28, 18)).metaMes
    expect(total).toBeCloseTo(3402, 0)
  })

  it('sin dotación no inventa un ratio', () => {
    expect(calcularIndicador(50, 0, D(2026, 12, 14, 16)).ratioActual).toBeNull()
  })

  it('más gente con la misma producción baja el ratio', () => {
    const a = calcularIndicador(100, 81, D(2026, 12, 14, 16)).ratioActual!
    const b = calcularIndicador(100, 90, D(2026, 12, 14, 16)).ratioActual!
    expect(b).toBeLessThan(a)
  })
})

describe('formato', () => {
  it('fmtRatio y tono', () => {
    expect(fmtRatio(23.4)).toBe('1/23')
    expect(fmtRatio(null)).toBe('1/—')
    expect(tonoRatio(15)).toBe('bajo')
    expect(tonoRatio(25)).toBe('medio')
    expect(tonoRatio(42)).toBe('meta')
  })
})
