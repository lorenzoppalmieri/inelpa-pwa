import { describe, expect, it } from 'vitest'
import { leerComponentes } from '../componentes.mjs'

const L = (n, item, tipo, plan, emit) => ({ LineNumber: n, ItemNo: item, ItemName: item, BaseQuantity: 2, PlannedQuantity: plan, IssuedQuantity: emit, Warehouse: 'ALM02', ProductionOrderIssueType: tipo })
const OF = [L(0, 'HIEPAN', 'im_Manual', 2, 0), L(1, 'CUBSPP', 'im_Backflush', 2, 0), L(2, 'HERPOR', 'im_Manual', 2, 2), L(3, 'TORNILLO', 'im_Manual', 2, 0)]
const sap = (of, items = 200) => { const p = []; return { p, pedir: async (_m, ruta) => {
  p.push(ruta)
  if (ruta.startsWith('/ProductionOrders')) return of
  return { status: items, data: { ManageBatchNumbers: ruta.includes('TORNILLO') ? 'tNO' : 'tYES', InventoryUOM: 'Kg' } }
} } }

describe('componentes manuales con lote de una OF', () => {
  it('solo manuales, con lote y todavía sin emitir; el artículo se consulta una vez', async () => {
    const s = sap({ status: 200, data: { ProductionOrderLines: OF } }); const cache = new Map()
    expect(await leerComponentes(s, 1, cache)).toEqual([{ linea: 0, itemCode: 'HIEPAN', nombre: 'HIEPAN', porUnidad: 2, uom: 'Kg', almacen: 'ALM02' }])
    await leerComponentes(s, 1, cache)
    expect(s.p.filter((r) => r.startsWith('/Items'))).toHaveLength(2)
  })
  it('OF inexistente = sin componentes; SAP caído = null (se reintenta)', async () => {
    expect(await leerComponentes(sap({ status: 404 }), 1, new Map())).toEqual([])
    expect(await leerComponentes(sap({ status: 0 }), 1, new Map())).toBeNull()
    expect(await leerComponentes(sap({ status: 200, data: { ProductionOrderLines: OF } }, 500), 1, new Map())).toBeNull()
  })
})

describe('v2.96: descripciones que faltan', () => {
  it('guarda las que hay, no vuelve a pedir las que SAP no conoce y corta si SAP se cae', async () => {
    const { leerNombres } = await import('../componentes.mjs')
    const pedidos = []; const no = new Set()
    const r = { A: { status: 200, data: { ItemName: ' Chapa Negra ' } }, B: { status: 404 }, C: { status: 0 }, D: { status: 200, data: { ItemName: 'x' } } }
    const sl = { pedir: async (_m, ruta) => { const c = ruta[8]; pedidos.push(c); return r[c] } }
    expect(await leerNombres(sl, ['A', 'B', 'C', 'D'], no)).toEqual({ A: 'Chapa Negra' })
    await leerNombres(sl, ['B'], no)
    expect(pedidos).toEqual(['A', 'B', 'C'])
  })
})
