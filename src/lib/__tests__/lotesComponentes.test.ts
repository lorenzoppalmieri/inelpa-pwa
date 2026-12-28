import { describe, expect, it } from 'vitest'
import { componentesPedidos, componentesSinLote, leerFilas, totalLotes } from '../lotesComponentes'

const LINEAS = [
  { itemCode: 'ALAALU0000014', porUnidad: 23.5, semi: false },
  { itemCode: 'BOBBAJ0000263', porUnidad: 1, semi: true },
]
describe('v2.93 lotes de componentes manuales', () => {
  it('insumos a logística, semielaborados al operario, por la cantidad de la tarea', () => {
    expect(componentesPedidos(LINEAS, { cantidad: 2 }, 'logistica')).toMatchObject([{ itemCode: 'ALAALU0000014', necesita: 47 }])
    expect(componentesPedidos(LINEAS, { cantidad: 2 }, 'operario')).toMatchObject([{ itemCode: 'BOBBAJ0000263', necesita: 2 }])
    expect(componentesPedidos(LINEAS, {}, 'todos')).toHaveLength(2)
    expect(componentesPedidos(undefined, {}, 'todos')).toEqual([])   // OF todavía sin leer: no se pide nada
  })
  it('falta el que no se cargó o quedó vacío', () => {
    const p = componentesPedidos(LINEAS, {}, 'todos')
    const c = (itemCode: string, n: number) => ({ id: itemCode, tareaId: 't', itemCode, lotes: n ? [{ lote: 'A', cantidad: n }] : [], actualizado: '' })
    expect(componentesSinLote(p, [c('ALAALU0000014', 1), c('BOBBAJ0000263', 0)]).map((x) => x.itemCode)).toEqual(['BOBBAJ0000263'])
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
