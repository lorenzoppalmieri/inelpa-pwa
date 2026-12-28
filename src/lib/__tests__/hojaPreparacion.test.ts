import { describe, expect, it } from 'vitest'
import { FILAS_HOJA, FILAS_ULTIMA, filasAgrupadas, hojasPreparacionHtml, paginar, type PedidoImpreso } from '../hojaPreparacion'
import type { MaterialCalculado } from '../materiales'

const mat = (n: number, semi = false, nombre = `Material ${n}`): MaterialCalculado =>
  ({ codigo: `C${n}`, nombre, cantidad: 1.5, unidad: 'kg', esSemielaborado: semi, emisionManual: false })
const pedido = (materiales: MaterialCalculado[], x: Partial<PedidoImpreso> = {}): PedidoImpreso =>
  ({ of: '300', titulo: 'TTD', cantidad: 1, estacion: 'Línea PO', sector: 'Montaje', arranque: 'hoy', materiales, lotes: new Map(), ...x })
const lista = (semis: number, insumos: number) => [...Array.from({ length: semis }, (_, i) => mat(i, true)), ...Array.from({ length: insumos }, (_, i) => mat(100 + i))]

describe('v2.97 hoja de preparación', () => {
  it('para cualquier cantidad: no pierde ni repite materiales, respeta el alto y las firmas entran', () => {
    for (let n = 1; n <= 90; n++) for (const s of [0, 1, Math.floor(n / 2), n]) {
      const filas = filasAgrupadas(lista(s, n - s)); const hojas = paginar(filas)
      expect(hojas.flat()).toEqual(filas)
      hojas.forEach((h, i) => {
        expect(h.length).toBeGreaterThan(0)
        expect(h.length).toBeLessThanOrEqual(i === hojas.length - 1 ? FILAS_ULTIMA : FILAS_HOJA)
        expect('grupo' in h[h.length - 1]).toBe(false)   // título solo al pie
      })
    }
  })
  it('la OF 300 (41 materiales): 2 casilleros por material, firmas una sola vez y OF en cada hoja', () => {
    const html = hojasPreparacionHtml([pedido(lista(6, 35))], 'x')
    const hojas = html.split('<section>').length - 1
    expect(html.match(/<i><\/i>/g)).toHaveLength(82)
    expect(html.match(/Recibió conforme/g)).toHaveLength(1)
    expect(html.match(/<h2>OF 300/g)).toHaveLength(hojas)
    expect(html).toContain(`Hoja 1 de ${hojas}`)
  })
  it('lote: impreso si está cargado, renglón si falta, guion si no lleva; y escapa el HTML', () => {
    const html = hojasPreparacionHtml([pedido([mat(1), mat(2), mat(3, false, '<b>3/8"</b>')], { lotes: new Map([['C1', 'R-15'], ['C2', '']]) })], 'x')
    expect(html).toContain('<td class="lote">R-15</td>')
    expect(html.match(/class="linea"/g)).toHaveLength(1)
    expect(html).toContain('<td class="lote">—</td>')
    expect(html).not.toContain('<b>3/8')
  })
  it('varios pedidos: cada uno numera sus hojas', () => {
    expect(hojasPreparacionHtml([pedido(lista(0, 3)), pedido(lista(0, 4), { of: '301' })], 'x').match(/Hoja 1 de 1/g)).toHaveLength(2)
  })
})
