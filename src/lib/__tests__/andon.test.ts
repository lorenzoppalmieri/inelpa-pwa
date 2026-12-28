import { describe, expect, it } from 'vitest'
import { calcularAndon, pctVisible, tierDe } from '../andon'

describe('Andon (v2.88)', () => {
  it('sin objetivo cargado no figura como incumplimiento', () => {
    const [f] = calcularAndon([], new Map(), '2026-12')
    expect(f.tier.id).toBe('sin_objetivo')
    expect(calcularAndon([], new Map([['montaje_dist', 10]]), '2026-12')[0].tier.id).toBe('rojo')
  })
  it('el número que se ve siempre cae dentro del rango de su etiqueta', () => {
    for (const [p, visible, id] of [[0.795, 79, 'rojo'], [0.8, 80, 'verde'], [0.905, 90, 'verde'], [0.91, 91, 'verde_fuerte'], [0.995, 99, 'verde_fuerte'], [1, 100, 'violeta'], [0.29, 29, 'rojo']] as const) {
      expect(pctVisible(p)).toBe(visible)
      expect(tierDe(p).id).toBe(id)
    }
  })
  it('ninguna etiqueta habla de premios', () => {
    for (const p of [0, 0.85, 0.95, 1]) expect(tierDe(p).label).not.toMatch(/premio/i)
  })
})
