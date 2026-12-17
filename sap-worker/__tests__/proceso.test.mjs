import { describe, expect, it } from 'vitest'
import { procesar } from '../proceso.mjs'
import { ServiceLayer } from '../serviceLayer.mjs'

// ============================================================
// v2.73 — Un movimiento de punta a punta contra un SAP SIMULADO.
// El SAP falso registra cada request y responde según la ruta.
// ============================================================
const ID = '3f1c2a5e-8b7d-4c1a-9e2f-0a1b2c3d4e5f'
const MOV = {
  id: ID, docEntry: 317, docNum: '206', itemCode: 'TTD13V0000070', cantidad: 1, almacen: 'ALM03', serie: '999',
  fechaDoc: '2026-12-07', intentos: 1, emisiones: [],
  lotesComponentes: [{ itemCode: 'PARDIS0000130', lote: '001' }], componentesConLote: ['PARDIS0000130'],
}
const OF = {
  AbsoluteEntry: 317, DocumentNumber: 206, ProductionOrderStatus: 'boposReleased',
  ProductionOrderLines: [
    { LineNumber: 2, ItemNo: 'PARDIS0000130', BaseQuantity: 1, PlannedQuantity: 1, IssuedQuantity: 0, Warehouse: 'ALM07', ProductionOrderIssueType: 'im_Manual' },
    { LineNumber: 3, ItemNo: 'BULBUL0000020', BaseQuantity: 27, PlannedQuantity: 27, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Backflush' },
  ],
}

function sapFalso(respuestas = {}) {
  const pedidos = []
  return {
    pedidos,
    pedir: async (metodo, ruta, cuerpo) => {
      pedidos.push({ metodo, ruta, cuerpo })
      for (const [patron, resp] of Object.entries(respuestas)) {
        if (`${metodo} ${ruta}`.startsWith(patron)) return typeof resp === 'function' ? resp(cuerpo) : resp
      }
      if (metodo === 'GET' && ruta.startsWith('/ProductionOrders(')) return { status: 200, data: OF }
      if (metodo === 'POST' && ruta === '/InventoryGenExits') return { status: 201, data: { DocEntry: 172, DocNum: 99 } }
      if (metodo === 'POST' && ruta === '/InventoryGenEntries') return { status: 201, data: { DocEntry: 116, DocNum: 27 } }
      if (metodo === 'GET') return { status: 200, data: { value: [] } }
      return { status: 500, data: null }
    },
  }
}
const nada = () => {}

describe('procesar un recibo', () => {
  it('caso B completo: emite la parte activa con su lote y después recibe el trafo con su serie', async () => {
    const sap = sapFalso()
    const r = await procesar(sap, MOV, nada)
    expect(r).toEqual({
      resultado: 'ok', sapDocEntry: 116, sapDocNum: 27,
      emisiones: [{ itemCode: 'PARDIS0000130', lote: '001', cantidad: 1, docEntry: 172, docNum: 99 }],
    })
    expect(sap.pedidos.map((p) => `${p.metodo} ${p.ruta.split('?')[0]}`))
      .toEqual(['GET /ProductionOrders(317)', 'POST /InventoryGenExits', "GET /Items('TTD13V0000070')", 'POST /InventoryGenEntries'])
    expect(sap.pedidos[3].cuerpo.DocumentLines[0].SerialNumbers).toEqual([{ InternalSerialNumber: '999', Quantity: 1 }])
  })

  it('falta stock (-5002): queda en error con la explicación, y conserva la emisión ya hecha', async () => {
    const sap = sapFalso({
      'POST /InventoryGenEntries': { status: 400, data: { error: { code: '-5002', message: "would not cause the item's inventory to fall below zero" } } },
    })
    const r = await procesar(sap, MOV, nada)
    expect(r.resultado).toBe('error')
    expect(r.errorCodigo).toBe('-5002')
    expect(r.errorMensaje).toContain('Falta stock')
    expect(r.emisiones).toHaveLength(1)   // al reintentar no se vuelve a emitir la parte activa
  })

  it('al reintentar, no repite la emisión que ya estaba hecha', async () => {
    const sap = sapFalso()
    const r = await procesar(sap, { ...MOV, emisiones: [{ itemCode: 'PARDIS0000130', docNum: 99 }] }, nada)
    expect(r.resultado).toBe('ok')
    expect(sap.pedidos.filter((p) => p.ruta === '/InventoryGenExits')).toHaveLength(0)
  })

  it('si un intento anterior pudo haber llegado, primero busca en SAP y no duplica', async () => {
    const sap = sapFalso({ 'GET /InventoryGenEntries': { status: 200, data: { value: [{ DocEntry: 116, DocNum: 27 }] } } })
    const r = await procesar(sap, { ...MOV, intentos: 2 }, nada)
    expect(r).toMatchObject({ resultado: 'ok', sapDocNum: 27 })
    expect(sap.pedidos.some((p) => p.metodo === 'POST')).toBe(false)
  })

  it('si no puede verificar, no manda nada y lo marca "incierto" para revisar a mano', async () => {
    const sap = sapFalso({ 'GET /InventoryGenEntries': { status: 400, data: { error: { message: 'filtro no soportado' } } } })
    const r = await procesar(sap, { ...MOV, intentos: 2 }, nada)
    expect(r.resultado).toBe('incierto')
    expect(sap.pedidos.some((p) => p.metodo === 'POST')).toBe(false)
  })

  it('componente manual con lote desconocido: no lo emite (lo emite INELPA a mano en SAP), lo anota y hace el recibo', async () => {
    const sap = sapFalso()
    const r = await procesar(sap, { ...MOV, lotesComponentes: [] }, nada)
    expect(r).toMatchObject({ resultado: 'ok', sapDocNum: 27 })
    expect(r.emisiones).toEqual([{ itemCode: 'PARDIS0000130', aMano: true }])
    expect(sap.pedidos.filter((p) => p.metodo === 'POST').map((p) => p.ruta)).toEqual(['/InventoryGenEntries'])
  })

  it('OF 774: SAP dice que PLACOB0000013 lleva lote -> no lo emite y lo anota; emite el manual sin lote y hace el recibo', async () => {
    const OF774 = { AbsoluteEntry: 1684, DocumentNumber: 774, ProductionOrderStatus: 'boposReleased', ProductionOrderLines: [
      { LineNumber: 0, ItemNo: 'AISCAN0000014', BaseQuantity: 0.5, PlannedQuantity: 1, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Manual' },
      { LineNumber: 1, ItemNo: 'PLACOB0000013', BaseQuantity: 3, PlannedQuantity: 6, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Manual' },
      { LineNumber: 2, ItemNo: 'ALACOB0000009', BaseQuantity: 10, PlannedQuantity: 20, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Backflush' },
    ] }
    const sap = sapFalso({
      'GET /ProductionOrders(': { status: 200, data: OF774 },
      "GET /Items('PLACOB0000013')": { status: 200, data: { ItemCode: 'PLACOB0000013', ManageBatchNumbers: 'tYES', ManageSerialNumbers: 'tNO' } },
      "GET /Items('AISCAN0000014')": { status: 200, data: { ItemCode: 'AISCAN0000014', ManageBatchNumbers: 'tNO', ManageSerialNumbers: 'tNO' } },
    })
    const r = await procesar(sap, { ...MOV, serie: undefined, lote: 'L-774', docEntry: 1684, docNum: '774', cantidad: 2, lotesComponentes: [], componentesConLote: [] }, nada)
    expect(r.resultado).toBe('ok')
    const posts = sap.pedidos.filter((p) => p.metodo === 'POST')
    expect(posts.map((p) => p.ruta)).toEqual(['/InventoryGenExits', '/InventoryGenEntries'])
    expect(posts[0].cuerpo.DocumentLines[0]).toMatchObject({ BaseType: 202, BaseEntry: 1684, BaseLine: 0, Quantity: 1 })
    expect(r.emisiones.find((e) => e.itemCode === 'PLACOB0000013')).toEqual({ itemCode: 'PLACOB0000013', aMano: true })
    expect(r.emisiones.some((e) => e.itemCode === 'ALACOB0000009')).toBe(false)   // automático: lo consume SAP con el recibo
  })

  it('al reintentar, el componente anotado "a mano" no se vuelve a consultar ni emitir', async () => {
    const sap = sapFalso()
    const r = await procesar(sap, { ...MOV, lotesComponentes: [], emisiones: [{ itemCode: 'PARDIS0000130', aMano: true }] }, nada)
    expect(r.resultado).toBe('ok')
    expect(sap.pedidos.some((p) => p.ruta.startsWith("/Items('PARDIS0000130')"))).toBe(false)
  })

  it('17/12: si el producto NO lleva lote en SAP, el recibo va sin BatchNumbers aunque la tarea tenga lote', async () => {
    const sap = sapFalso({ "GET /Items('BOBBAJ0000154')": { status: 200, data: { ItemCode: 'BOBBAJ0000154', ManageBatchNumbers: 'tNO', ManageSerialNumbers: 'tNO' } } })
    const r = await procesar(sap, { ...MOV, itemCode: 'BOBBAJ0000154', serie: undefined, lote: 'sdfsfsd', emisiones: [{ itemCode: 'PARDIS0000130', aMano: true }] }, nada)
    expect(r.resultado).toBe('ok')
    const linea = sap.pedidos.find((p) => p.ruta === '/InventoryGenEntries').cuerpo.DocumentLines[0]
    expect(linea.BatchNumbers).toBeUndefined()
    expect(linea).toMatchObject({ BaseType: 202, BaseEntry: 317, TransactionType: 'botrntComplete' })
  })

  it('17/12: si el producto lleva lote en SAP, va con su lote; sin lote, error claro y no se manda el recibo', async () => {
    const conLote = { "GET /Items('BOBBAJ0000154')": { status: 200, data: { ItemCode: 'BOBBAJ0000154', ManageBatchNumbers: 'tYES', ManageSerialNumbers: 'tNO' } } }
    const base = { ...MOV, itemCode: 'BOBBAJ0000154', serie: undefined, emisiones: [{ itemCode: 'PARDIS0000130', aMano: true }] }
    const s1 = sapFalso(conLote)
    await procesar(s1, { ...base, lote: 'L1' }, nada)
    expect(s1.pedidos.find((p) => p.ruta === '/InventoryGenEntries').cuerpo.DocumentLines[0].BatchNumbers).toEqual([{ BatchNumber: 'L1', Quantity: 1 }])
    const s2 = sapFalso(conLote)
    const r2 = await procesar(s2, { ...base, lote: null }, nada)
    expect(r2).toMatchObject({ resultado: 'error', errorCodigo: 'FALTA_LOTE' })
    expect(s2.pedidos.some((p) => p.ruta === '/InventoryGenEntries')).toBe(false)
  })

  it('OF no liberada en SAP: error claro, sin mandar nada', async () => {
    const sap = sapFalso({ 'GET /ProductionOrders(': { status: 200, data: { ...OF, ProductionOrderStatus: 'boposClosed' } } })
    const r = await procesar(sap, MOV, nada)
    expect(r).toMatchObject({ resultado: 'error', errorCodigo: 'OF_NO_LIBERADA' })
  })

  it('sin red: se reintenta solo', async () => {
    const sap = sapFalso({ 'GET /ProductionOrders(': { status: 0, data: { error: { message: 'Sin conexión con SAP: ETIMEDOUT' } } } })
    expect((await procesar(sap, MOV, nada)).resultado).toBe('reintentar')
  })
})

describe('sesión del Service Layer', () => {
  // Se reemplaza la llamada HTTP (crudoSinTraza) para simular a SAP; cookies y
  // traza las sigue manejando el cliente real.
  class SlFalso extends ServiceLayer {
    constructor(respuestas) { super({ url: 'https://c1164u.sl.seidor.cloud:2053/b1s/v2', companyDB: 'SI_INELPA', usuario: 'pwa', clave: 'clave-secreta' }); this.r = respuestas; this.llamadas = []; this.headers = [] }
    async crudoSinTraza(metodo, ruta) {
      this.llamadas.push(`${metodo} ${ruta}`)
      this.headers.push(this.cookies)
      return this.r.shift()
    }
  }
  const login = { status: 200, data: { SessionTimeout: 30 }, setCookie: ['B1SESSION=abc; path=/b1s/v2; Secure', 'ROUTEID=.node1; path=/b1s', 'OTRA=1'] }

  it('v2.83: inicia sesión y manda TODAS las cookies del servidor (SAP + balanceador) en los pedidos siguientes', async () => {
    const sl = new SlFalso([login, { status: 200, data: { value: [] } }])
    await sl.pedir('GET', '/ProductionOrders?$top=1')
    expect(sl.llamadas).toEqual(['POST /Login', 'GET /ProductionOrders?$top=1'])
    expect(sl.headers[1]).toBe('B1SESSION=abc; ROUTEID=.node1; OTRA=1')
  })

  it('v2.83: si el balanceador cambia ROUTEID en una respuesta, el pedido siguiente usa el nuevo', async () => {
    const sl = new SlFalso([login, { status: 200, data: {}, setCookie: ['ROUTEID=.node2; path=/b1s'] }, { status: 201, data: { DocNum: 1 } }])
    await sl.pedir('GET', '/ProductionOrders(1)')
    await sl.pedir('POST', '/InventoryGenEntries', {})
    expect(sl.headers[2]).toBe('B1SESSION=abc; ROUTEID=.node2; OTRA=1')
  })

  it('v2.83: la traza guarda payload y respuesta de cada llamada, nunca el /Login', async () => {
    const sl = new SlFalso([login, { status: 201, data: { DocEntry: 55, DocNum: 9 } }])
    await sl.pedir('POST', '/InventoryGenEntries', { DocumentLines: [{ BaseType: 202, BaseEntry: 612 }] })
    const t = sl.tomarTraza()
    expect(t).toHaveLength(1)
    expect(t[0]).toMatchObject({ metodo: 'POST', ruta: '/InventoryGenEntries', status: 201, respuesta: { DocEntry: 55, DocNum: 9 } })
    expect(t[0].payload.DocumentLines[0].BaseEntry).toBe(612)
    expect(JSON.stringify(t)).not.toContain('clave-secreta')
    expect(sl.tomarTraza()).toEqual([])
  })

  it('si la sesión venció, vuelve a iniciar sesión y repite UNA vez', async () => {
    const vencida = { status: 401, data: { error: { code: 301, message: 'Invalid session' } } }
    const sl = new SlFalso([login, vencida, login, { status: 201, data: { DocNum: 27 } }])
    const r = await sl.pedir('POST', '/InventoryGenEntries', {})
    expect(r.status).toBe(201)
    expect(sl.llamadas).toEqual(['POST /Login', 'POST /InventoryGenEntries', 'POST /Login', 'POST /InventoryGenEntries'])
  })

  it('si el login falla (clave incorrecta), devuelve ese error sin insistir', async () => {
    const sl = new SlFalso([{ status: 401, data: { error: { code: 100000027, message: 'Fail to get DB Credentials' } }, setCookie: [] }])
    const r = await sl.pedir('GET', '/ProductionOrders')
    expect(r.status).toBe(401)
    expect(sl.llamadas).toEqual(['POST /Login'])
  })
})
