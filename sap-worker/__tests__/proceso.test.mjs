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

  const conLoteSap = (code, si) => ({ status: 200, data: { ItemCode: code, ManageBatchNumbers: si ? 'tYES' : 'tNO', ManageSerialNumbers: 'tNO' } })
  const OF774 = (emitido = 0) => ({ AbsoluteEntry: 1684, DocumentNumber: 774, ProductionOrderStatus: 'boposReleased', ProductionOrderLines: [
    { LineNumber: 0, ItemNo: 'AISCAN0000014', BaseQuantity: 0.5, PlannedQuantity: 1, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Manual' },
    { LineNumber: 1, ItemNo: 'PLACOB0000013', BaseQuantity: 11.5, PlannedQuantity: 23, IssuedQuantity: emitido, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Manual' },
    { LineNumber: 2, ItemNo: 'ALACOB0000009', BaseQuantity: 10, PlannedQuantity: 20, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Backflush' },
  ] })
  const sap774 = (of) => sapFalso({ 'GET /ProductionOrders(': { status: 200, data: of },
    "GET /Items('PLACOB0000013')": conLoteSap('PLACOB0000013', true), "GET /Items('AISCAN0000014')": conLoteSap('AISCAN0000014', false) })
  const mov774 = { ...MOV, itemCode: 'BOBBAJ0000154', serie: undefined, lote: 'L-774', docEntry: 1684, docNum: '774', cantidad: 2, lotesComponentes: [], componentesConLote: [] }

  it('v2.93: falta el lote de un componente manual -> no manda NADA y dice cuál', async () => {
    const sap = sap774(OF774())
    const r = await procesar(sap, mov774, nada)
    expect(r).toMatchObject({ resultado: 'error', errorCodigo: 'FALTA_LOTE_COMP' })
    expect(r.errorMensaje).toContain('PLACOB0000013')
    expect(r.errorMensaje).not.toContain('AISCAN0000014')
    expect(sap.pedidos.some((p) => p.metodo === 'POST')).toBe(false)
  })

  it('v2.93: con los lotes cargados emite la cantidad real repartida en dos lotes, y después el recibo', async () => {
    const sap = sap774(OF774())
    const r = await procesar(sap, { ...mov774, lotesComponentes: [
      { itemCode: 'PLACOB0000013', lote: 'R1', cantidad: 15 }, { itemCode: 'PLACOB0000013', lote: 'R2', cantidad: 8.5 },
    ] }, nada)
    expect(r.resultado).toBe('ok')
    const posts = sap.pedidos.filter((p) => p.metodo === 'POST')
    expect(posts.map((p) => p.ruta)).toEqual(['/InventoryGenExits', '/InventoryGenExits', '/InventoryGenEntries'])
    expect(posts[1].cuerpo.DocumentLines[0]).toMatchObject({ BaseLine: 1, Quantity: 23.5, WarehouseCode: 'ALM03',
      BatchNumbers: [{ BatchNumber: 'R1', Quantity: 15 }, { BatchNumber: 'R2', Quantity: 8.5 }] })
    expect(posts[0].cuerpo.DocumentLines[0].BatchNumbers).toBeUndefined()
  })

  it('v2.93: si ya lo emitieron a mano en SAP, ni lo pide ni lo repite (aunque tenga lote cargado)', async () => {
    const sap = sap774(OF774(23))
    const r = await procesar(sap, { ...mov774, lotesComponentes: [{ itemCode: 'PLACOB0000013', lote: 'R1', cantidad: 23 }], emisiones: [{ itemCode: 'PLACOB0000013', aMano: true }] }, nada)
    expect(r.resultado).toBe('ok')
    expect(r.emisiones.map((e) => e.itemCode)).toEqual(['AISCAN0000014'])
  })

  it('v2.93: transformador: el lote de la parte activa cargado por logística gana al de la ficha', async () => {
    const sap = sapFalso()
    await procesar(sap, { ...MOV, lotesComponentes: [{ itemCode: 'PARDIS0000130', lote: 'FICHA' }, { itemCode: 'PARDIS0000130', lote: 'LOGI', cantidad: 1 }] }, nada)
    expect(sap.pedidos.find((p) => p.ruta === '/InventoryGenExits').cuerpo.DocumentLines[0].BatchNumbers).toEqual([{ BatchNumber: 'LOGI', Quantity: 1 }])
  })

  it('17/12: si el producto NO lleva lote en SAP, el recibo va sin BatchNumbers aunque la tarea tenga lote', async () => {
    const sap = sapFalso({ "GET /Items('BOBBAJ0000154')": { status: 200, data: { ItemCode: 'BOBBAJ0000154', ManageBatchNumbers: 'tNO', ManageSerialNumbers: 'tNO' } } })
    const r = await procesar(sap, { ...MOV, itemCode: 'BOBBAJ0000154', serie: undefined, lote: 'sdfsfsd' }, nada)
    expect(r.resultado).toBe('ok')
    const linea = sap.pedidos.find((p) => p.ruta === '/InventoryGenEntries').cuerpo.DocumentLines[0]
    expect(linea.BatchNumbers).toBeUndefined()
    expect(linea).toMatchObject({ BaseType: 202, BaseEntry: 317, TransactionType: 'botrntComplete' })
  })

  it('17/12: si el producto lleva lote en SAP, va con su lote; sin lote, error claro y no se manda el recibo', async () => {
    const conLote = { "GET /Items('BOBBAJ0000154')": { status: 200, data: { ItemCode: 'BOBBAJ0000154', ManageBatchNumbers: 'tYES', ManageSerialNumbers: 'tNO' } } }
    const base = { ...MOV, itemCode: 'BOBBAJ0000154', serie: undefined }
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
    expect(sl.tomarTraza().map((t) => t.status)).toEqual([201])   // el 401 de renovación no se muestra
    expect(sl.llamadas).toEqual(['POST /Login', 'POST /InventoryGenEntries', 'POST /Login', 'POST /InventoryGenEntries'])
  })

  it('si el login falla (clave incorrecta), devuelve ese error sin insistir', async () => {
    const sl = new SlFalso([{ status: 401, data: { error: { code: 100000027, message: 'Fail to get DB Credentials' } }, setCookie: [] }])
    const r = await sl.pedir('GET', '/ProductionOrders')
    expect(r.status).toBe(401)
    expect(sl.llamadas).toEqual(['POST /Login'])
  })
})

describe('22/12: recibo sin stock (OF 877 real)', () => {
  const L = (n, item, tipo, base) => ({ LineNumber: n, VisualOrder: n, ItemNo: item, BaseQuantity: base, PlannedQuantity: base, IssuedQuantity: base, Warehouse: 'ALM03', ProductionOrderIssueType: tipo })
  const OF877 = { ProductionOrderStatus: 'boposReleased', ProductionOrderLines: [
    L(0, 'BOBBAJ0000263', 'im_Manual', 1), L(1, 'AISCAN0000008', 'im_Backflush', 3.24), L(2, 'AISCAR0000038', 'im_Backflush', 0.88),
    L(3, 'ALAALU0000014', 'im_Manual', 23.5), L(4, 'AISESC0000003', 'im_Backflush', 5.21), L(5, 'AISECP0000038', 'im_Backflush', 14.62),
    L(6, 'AISSAL0000001', 'im_Backflush', 17.04),
  ] }
  const rechazo = { status: 400, data: { error: { code: '-5002', message: "Make sure that the consumed quantity of the component item would not cause the item's inventory to fall below zero  [IGE1.WhsCode][line: 4] , 'Production Order no: 877 Line: 6'  [Message 3559-7]" } } }
  const mov = { ...MOV, itemCode: 'BOBALT0000263', docNum: '877', lote: 'L', serie: undefined }

  it('sin dato de stock: nombra la línea de la OF (6), no la del recibo (4)', async () => {
    const r = await procesar(sapFalso({ 'GET /ProductionOrders(': { status: 200, data: OF877 }, 'POST /InventoryGenEntries': rechazo }), mov, nada)
    expect(r.errorMensaje).toContain('AISECP0000038')
    expect(r.errorMensaje).not.toContain('ALAALU0000014')
  })
  it('con stock consultado: lista todos los que faltan y solo esos', async () => {
    const st = (n) => ({ status: 200, data: { ItemWarehouseInfoCollection: [{ WarehouseCode: 'ALM01', InStock: 999 }, { WarehouseCode: 'ALM03', InStock: n }] } })
    const r = await procesar(sapFalso({
      'GET /ProductionOrders(': { status: 200, data: OF877 }, 'POST /InventoryGenEntries': rechazo,
      "GET /Items('AISCAN0000008')": st(100), "GET /Items('AISCAR0000038')": st(0.88), "GET /Items('AISESC0000003')": st(50),
      "GET /Items('AISECP0000038')": st(2), "GET /Items('AISSAL0000001')": st(0),
    }), mov, nada)
    expect(r.errorMensaje).toBe('Falta stock en ALM03 de consumo automático: AISECP0000038: necesita 14,62, hay 2; AISSAL0000001: necesita 17,04, hay 0. Cargar stock en SAP y Reintentar.')
  })
})

describe('28/12: SAP ya tiene un documento con fecha posterior (OF 1054 real)', () => {
  const rechazo = { status: 400, data: { error: { code: '-10', message: '10000431 - There is a document of this type with a later posting date [OINV.DocDate]' } } }
  const base = { ...MOV, emisiones: [{ itemCode: 'PARDIS0000130', docNum: 1 }] }
  it('vuelve a mandar el mismo recibo con la fecha de hoy', async () => {
    const sap = sapFalso({ 'POST /InventoryGenEntries': (c) => c.DocDate === '2026-12-07' ? rechazo : { status: 201, data: { DocEntry: 5, DocNum: 50 } } })
    const r = await procesar(sap, base, nada)
    expect(r).toMatchObject({ resultado: 'ok', sapDocNum: 50 })
    const p = sap.pedidos.filter((x) => x.metodo === 'POST').map((x) => x.cuerpo)
    expect(p).toHaveLength(2)
    expect(p[1]).toEqual({ ...p[0], DocDate: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) })
  })
  it('si tampoco acepta la de hoy, no insiste ni habla de stock', async () => {
    const sap = sapFalso({ 'POST /InventoryGenEntries': rechazo })
    const r = await procesar(sap, base, nada)
    expect(sap.pedidos.filter((x) => x.metodo === 'POST')).toHaveLength(2)
    expect(r.errorMensaje).toMatch(/fecha/)
    expect(r.errorMensaje).not.toMatch(/stock/i)
  })
})

describe('v2.95: la emisión sale al entregar, separada del recibo', () => {
  const EMI = { id: ID, tipo: 'emision', docEntry: 1684, docNum: '774', itemCode: 'PLACOB0000013', cantidad: 22, fechaDoc: '2026-12-28', intentos: 1, lotesComponentes: [{ lote: 'R1', cantidad: 12 }, { lote: 'R2', cantidad: 10 }] }
  const of = (emitido, tipo = 'im_Manual', estado = 'boposReleased') => ({ status: 200, data: { ProductionOrderStatus: estado, ProductionOrderLines: [
    { LineNumber: 1, ItemNo: 'PLACOB0000013', BaseQuantity: 11.5, PlannedQuantity: 23, IssuedQuantity: emitido, Warehouse: 'ALM03', ProductionOrderIssueType: tipo }] } })
  const posts = (s) => s.pedidos.filter((p) => p.metodo === 'POST')

  it('emite solo ese componente, con sus lotes, y nunca hace un recibo', async () => {
    const s = sapFalso({ 'GET /ProductionOrders(': of(0) })
    expect(await procesar(s, EMI, nada)).toMatchObject({ resultado: 'ok', sapDocNum: 99 })
    expect(posts(s)).toHaveLength(1)
    expect(posts(s)[0]).toMatchObject({ ruta: '/InventoryGenExits', cuerpo: { DocumentLines: [{ BaseEntry: 1684, BaseLine: 1, Quantity: 22, BatchNumbers: [{ BatchNumber: 'R1', Quantity: 12 }, { BatchNumber: 'R2', Quantity: 10 }] }] } })
  })
  it('no repite: ya emitido a mano, o ya enviado en un intento anterior', async () => {
    const a = sapFalso({ 'GET /ProductionOrders(': of(23) })
    expect((await procesar(a, EMI, nada)).resultado).toBe('ok')
    const b = sapFalso({ 'GET /ProductionOrders(': of(0), 'GET /InventoryGenExits': { status: 200, data: { value: [{ DocEntry: 7, DocNum: 70 }] } } })
    expect(await procesar(b, { ...EMI, intentos: 2 }, nada)).toMatchObject({ resultado: 'ok', sapDocNum: 70 })
    const c = sapFalso({ 'GET /InventoryGenExits': { status: 400, data: null } })
    expect((await procesar(c, { ...EMI, intentos: 2 }, nada)).resultado).toBe('incierto')
    for (const s of [a, b, c]) expect(posts(s)).toHaveLength(0)
  })
  it('automático, OF cerrada o artículo ajeno: error claro sin mandar nada', async () => {
    for (const [o, item, cod] of [[of(0, 'im_Backflush'), 'PLACOB0000013', 'ES_AUTOMATICO'], [of(0, 'im_Manual', 'boposClosed'), 'PLACOB0000013', 'OF_NO_LIBERADA'], [of(0), 'OTRO', 'NO_ESTA_EN_OF']]) {
      const s = sapFalso({ 'GET /ProductionOrders(': o })
      expect(await procesar(s, { ...EMI, itemCode: item }, nada)).toMatchObject({ resultado: 'error', errorCodigo: cod })
      expect(posts(s)).toHaveLength(0)
    }
  })
  it('el recibo no espera ni repite lo que Logística ya emitió, aunque quede saldo (22 de 23)', async () => {
    const s = sapFalso({ 'GET /ProductionOrders(': of(22), "GET /Items('PLACOB0000013')": { status: 200, data: { ManageBatchNumbers: 'tYES' } } })
    const rec = { ...MOV, itemCode: 'BOBBAJ0000154', serie: undefined, lote: 'L', cantidad: 2, lotesComponentes: [], componentesConLote: [] }
    expect(await procesar(s, rec, nada)).toMatchObject({ resultado: 'error', errorCodigo: 'FALTA_LOTE_COMP' })
    expect((await procesar(s, { ...rec, emitidos: ['PLACOB0000013'] }, nada)).resultado).toBe('ok')
    expect(posts(s).map((p) => p.ruta)).toEqual(['/InventoryGenEntries'])
  })
})

describe('v3.00: lote inexistente en la emisión (OF 1141)', () => {
  const EMI = { id: ID, tipo: 'emision', docEntry: 9, docNum: '1141', itemCode: 'PLACOB0000012', cantidad: 18.5, fechaDoc: '2026-12-28', intentos: 1, lotesComponentes: [{ lote: '281226', cantidad: 18.5 }] }
  const base = {
    'GET /ProductionOrders(': { status: 200, data: { ProductionOrderStatus: 'boposReleased', ProductionOrderLines: [{ LineNumber: 0, ItemNo: 'PLACOB0000012', BaseQuantity: 9.25, PlannedQuantity: 18.5, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Manual' }] } },
    'POST /InventoryGenExits': { status: 400, data: { error: { code: '-5002', message: '480000112 - Batch/serial number 281226 selected in row 1 does not exist; specify a valid batch/serial number' } } },
  }
  const con = async (lotes) => (await procesar(sapFalso({ ...base, 'GET /BatchNumberDetails': lotes }), EMI, nada)).errorMensaje
  it('lista los que hay, avisa si no hay ninguno, y si SAP no contesta no inventa', async () => {
    expect(await con({ status: 200, data: { value: [{ Batch: 'R-10' }, { Batch: 'R-11' }] } })).toContain('no existe en SAP. Corregir el número de lote en Logística: se manda solo al guardarlo. Lotes cargados en SAP: R-10, R-11.')
    expect(await con({ status: 200, data: { value: [] } })).toContain('SAP no tiene ningún lote cargado para ese artículo.')
    expect(await con({ status: 400, data: null })).toMatch(/guardarlo\.$/)
  })
})
