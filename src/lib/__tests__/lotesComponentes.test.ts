import { describe, expect, it } from 'vitest'
import { componentesPedidos, componentesSinLote, controlEntrega, leerFilas, lotesAutomaticos, totalLotes } from '../lotesComponentes'

const LINEAS = [
  { itemCode: 'ALAALU0000014', porUnidad: 23.5, semi: false },
  { itemCode: 'BOBBAJ0000263', porUnidad: 1, semi: true },
]
describe('v2.93 lotes de componentes manuales', () => {
  it('logística carga todos (insumos y semielaborados), por la cantidad de la tarea', () => {
    expect(componentesPedidos(LINEAS, { cantidad: 2 })).toMatchObject([{ itemCode: 'ALAALU0000014', necesita: 47 }, { itemCode: 'BOBBAJ0000263', necesita: 2 }])
    expect(componentesPedidos(undefined, {})).toEqual([])   // OF todavía sin leer: no se pide nada
  })
  it('falta el que no se cargó o quedó vacío', () => {
    const p = componentesPedidos(LINEAS, {})
    const c = (itemCode: string, n: number) => ({ id: itemCode, tareaId: 't', itemCode, lotes: n ? [{ lote: 'A', cantidad: n }] : [], actualizado: '' })
    expect(componentesSinLote(p, [c('ALAALU0000014', 1), c('BOBBAJ0000263', 0)]).map((x) => x.itemCode)).toEqual(['BOBBAJ0000263'])
  })
  it('v3.02: sin todos los lotes no se entrega; si SAP no leyó la OF, se avisa', () => {
    const p = componentesPedidos(LINEAS, {})
    expect(controlEntrega(p, false)).toBe('faltan')
    expect(controlEntrega([], true)).toBe('sin_leer')
    expect(controlEntrega([], false)).toBe('ok')   // completo, o la OF no lleva lotes
  })
  it('v3.06: los insumos se completan con 001; los semielaborados y lo ya cargado no se tocan', () => {
    const p = componentesPedidos([...LINEAS, { itemCode: 'PREINF0000116', porUnidad: 2, semi: false }], { cantidad: 2 })
    const t = { id: 't', estado: 'pendiente' as const }
    expect(lotesAutomaticos(t, p, [], 'x')).toEqual([
      { id: 't|ALAALU0000014', tareaId: 't', itemCode: 'ALAALU0000014', lotes: [{ lote: '001', cantidad: 47 }], cargadoPor: 'Automático', actualizado: 'x' },
    ])   // PREINF: está en el catálogo, es semielaborado aunque falte su receta
    expect(lotesAutomaticos(t, p, ['ALAALU0000014'], 'x')).toEqual([])
    expect(lotesAutomaticos({ id: 't', estado: 'finalizada' }, p, [], 'x')).toEqual([])
  })
  it('un lote sin cantidad vale la receta; varios exigen cantidad; coma decimal', () => {
    expect(leerFilas([{ lote: ' R1 ', cantidad: '' }], 23.5)).toEqual({ ok: true, lotes: [{ lote: 'R1', cantidad: 23.5 }] })
    const dos = leerFilas([{ lote: 'R1', cantidad: '15,2' }, { lote: 'R2', cantidad: '8.3' }], 23.5)
    expect(dos.ok && totalLotes(dos.lotes)).toBe(23.5)
    expect(leerFilas([{ lote: 'R1', cantidad: '15' }, { lote: 'R2', cantidad: '' }], 23.5).ok).toBe(false)
    expect(leerFilas([{ lote: 'R1', cantidad: '1' }, { lote: 'R1', cantidad: '2' }], 3).ok).toBe(false)
    expect(leerFilas([{ lote: 'R1', cantidad: '-1' }], 3).ok).toBe(false)
    expect(leerFilas([{ lote: 'R1', cantidad: 'abc' }], 3).ok).toBe(false)
  })
})
