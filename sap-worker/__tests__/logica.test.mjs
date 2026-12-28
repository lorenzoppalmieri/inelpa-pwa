import { describe, expect, it } from 'vitest'
import {
  armarEmision, armarRecibo, clasificarError, comentarioRecibo, explicarError, filtroComentario, planEmisiones,
} from '../logica.mjs'

// ============================================================
// v2.73 — Worker de SAP: cuerpos del Service Layer y decisiones.
// Los ejemplos salen del documento de ALAMO (Alcance_ServiceLayerSAP_INELPA):
//   caso A: OF 257 (DocEntry 425), VARVER0000015, ALM03
//   caso B: OF 206 (DocEntry 317), PARDIS0000130 lote 001 en ALM07, serie 999
// ============================================================
const MOV_A = {
  id: '3f1c2a5e-8b7d-4c1a-9e2f-0a1b2c3d4e5f', docEntry: 425, docNum: '257', itemCode: 'VARVER0000015',
  cantidad: 1, almacen: 'ALM03', fechaDoc: '2026-12-07', intentos: 1, emisiones: [],
  lotesComponentes: [], componentesConLote: [],
}

describe('recibo de producción (caso A)', () => {
  it('arma el cuerpo del documento de ALAMO, con fecha y comentario propios', () => {
    expect(armarRecibo(MOV_A)).toEqual({
      DocDate: '2026-12-07',
      Comments: 'PWA REC 3f1c2a5e-8b7d-4c1a-9e2f-0a1b2c3d4e5f',
      DocumentLines: [{ BaseType: 202, BaseEntry: 425, Quantity: 1, WarehouseCode: 'ALM03', TransactionType: 'botrntComplete' }],
    })
  })

  it('con lote (semielaborado que maneja lote) y con serie (transformador)', () => {
    const conLote = armarRecibo({ ...MOV_A, cantidad: 3, lote: 'L-045' })
    expect(conLote.DocumentLines[0].BatchNumbers).toEqual([{ BatchNumber: 'L-045', Quantity: 3 }])
    const trafo = armarRecibo({ ...MOV_A, docEntry: 317, serie: '999' })
    expect(trafo.DocumentLines[0].SerialNumbers).toEqual([{ InternalSerialNumber: '999', Quantity: 1 }])
  })

  it('sin almacén informado no manda WarehouseCode (SAP usa el de la OF)', () => {
    expect(armarRecibo({ ...MOV_A, almacen: null }).DocumentLines[0]).not.toHaveProperty('WarehouseCode')
  })
})

describe('emisiones manuales (caso B)', () => {
  const OF_206 = {
    ProductionOrderLines: [
      { LineNumber: 0, ItemNo: 'BULBUL0000020', ItemType: 'pit_Item', BaseQuantity: 27, PlannedQuantity: 27, IssuedQuantity: 0, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Backflush' },
      { LineNumber: 2, ItemNo: 'PARDIS0000130', ItemType: 'pit_Item', BaseQuantity: 1, PlannedQuantity: 1, IssuedQuantity: 0, Warehouse: 'ALM07', ProductionOrderIssueType: 'im_Manual' },
      { LineNumber: 5, ItemNo: 'ACCMAY0000001', ItemType: 'pit_Item', BaseQuantity: 1, PlannedQuantity: 1, IssuedQuantity: 1, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Manual' },
      { LineNumber: 9, ItemNo: 'MANOOBRA', ItemType: 'pit_Resource', BaseQuantity: 2, PlannedQuantity: 2, IssuedQuantity: 0, ProductionOrderIssueType: 'im_Manual' },
    ],
  }
  const MOV_B = { ...MOV_A, docEntry: 317, docNum: '206', itemCode: 'TTD13V0000070', serie: '999',
    lotesComponentes: [{ itemCode: 'PARDIS0000130', lote: '001' }], componentesConLote: ['PARDIS0000130'] }

  it('emite solo los manuales pendientes, con el lote de la parte activa; los automáticos los hace SAP', () => {
    expect(planEmisiones(MOV_B, OF_206)).toEqual({
      emisiones: [{ itemCode: 'PARDIS0000130', baseLine: 2, cantidad: 1, almacen: 'ALM07', lote: '001' }],
      faltanLote: [],
    })
  })

  it('el cuerpo de la emisión es el del documento de ALAMO', () => {
    const e = planEmisiones(MOV_B, OF_206).emisiones[0]
    expect(armarEmision(MOV_B, e)).toEqual({
      DocDate: '2026-12-07',
      Comments: `PWA EMI ${MOV_B.id} PARDIS0000130`,
      DocumentLines: [{ BaseType: 202, BaseEntry: 317, BaseLine: 2, Quantity: 1, WarehouseCode: 'ALM07', BatchNumbers: [{ BatchNumber: '001', Quantity: 1 }] }],
    })
  })

  it('si el componente maneja lote y no se lo conoce, no emite nada y lo informa', () => {
    expect(planEmisiones({ ...MOV_B, lotesComponentes: [] }, OF_206)).toEqual({ emisiones: [], faltanLote: ['PARDIS0000130'] })
  })

  it('un recibo parcial emite lo proporcional (3 de 10 unidades)', () => {
    const of = { ProductionOrderLines: [
      { LineNumber: 1, ItemNo: 'AISCAR0000028', BaseQuantity: 0.66, PlannedQuantity: 6.6, IssuedQuantity: 0, Warehouse: 'ALM05', ProductionOrderIssueType: 'im_Manual' },
    ] }
    expect(planEmisiones({ ...MOV_A, cantidad: 3 }, of).emisiones[0]).toMatchObject({ cantidad: 1.98 })
  })

  it('nunca emite más de lo pendiente, y no repite lo que ya emitió este movimiento', () => {
    const of = { ProductionOrderLines: [
      { LineNumber: 1, ItemNo: 'X', BaseQuantity: 2, PlannedQuantity: 10, IssuedQuantity: 9, ProductionOrderIssueType: 'im_Manual' },
      { LineNumber: 2, ItemNo: 'Y', BaseQuantity: 1, PlannedQuantity: 5, IssuedQuantity: 0, ProductionOrderIssueType: 'im_Manual' },
    ] }
    const r = planEmisiones({ ...MOV_A, cantidad: 3, emisiones: [{ itemCode: 'Y' }] }, of)
    expect(r.emisiones).toEqual([{ itemCode: 'X', baseLine: 1, cantidad: 1, almacen: undefined, lote: undefined }])
  })
})

describe('errores del Service Layer', () => {
  it('sesión vencida -> volver a iniciar sesión', () => {
    expect(clasificarError(401, null)).toBe('sesion')
    expect(clasificarError(400, { error: { code: 301, message: 'Invalid session or session already timeout.' } })).toBe('sesion')
  })

  it('red caída o SAP caído -> reintento automático', () => {
    expect(clasificarError(0, null)).toBe('reintentar')
    expect(clasificarError(502, null)).toBe('reintentar')
  })

  it('falta de stock (-5002) -> error de negocio, con explicación para planificación', () => {
    const data = { error: { code: '-5002', details: [], message: "Make sure that the consumed quantity of the component item would not cause the item's inventory to fall below zero [IGE1.WhsCode][line: 2]" } }
    expect(clasificarError(400, data)).toBe('negocio')
    expect(explicarError(400, data, 'Recibo')).toContain('Falta stock de un componente en SAP')
  })

  it('el formato viejo del Service Layer (message.value) también se lee', () => {
    expect(explicarError(400, { error: { code: -10, message: { lang: 'en-us', value: 'Batch number not found' } } })).toContain('Revisar el lote')
  })
})

describe('anti-duplicados', () => {
  it('el filtro por comentario escapa comillas', () => {
    expect(filtroComentario(comentarioRecibo(MOV_A))).toBe(`Comments eq 'PWA REC ${MOV_A.id}'`)
    expect(filtroComentario("a'b")).toBe("Comments eq 'a''b'")
  })
})

describe('403 del proxy del Service Layer (IP no habilitada)', () => {
  const html = { error: { message: '<!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML 2.0//EN"><html><head><title>403 Forbidden</title></head></html>' } }
  it('se reintenta solo (no queda en error) y se explica sin pegar el HTML', async () => {
    const { esBloqueoDeAcceso } = await import('../logica.mjs')
    expect(esBloqueoDeAcceso(403, html)).toBe(true)
    expect(clasificarError(403, html)).toBe('reintentar')
    const txt = explicarError(403, html)
    expect(txt).toMatch(/IP pública/)
    expect(txt).not.toMatch(/<html/i)
  })
  it('un 403 de SAP con código (permiso del usuario) sigue siendo de negocio', async () => {
    const { esBloqueoDeAcceso } = await import('../logica.mjs')
    const sap = { error: { code: -1029, message: { value: 'No permission for this action' } } }
    expect(esBloqueoDeAcceso(403, sap)).toBe(false)
    expect(clasificarError(403, sap)).toBe('negocio')
  })
  it('otra página HTML de error se resume', () => {
    expect(explicarError(502, { error: { message: '<html><body>Bad gateway</body></html>' } })).toBe('respuesta no es de SAP (HTTP 502)')
  })
})

describe('login rechazado por SAP', () => {
  it('"Fail to NONE-SSO login from SLD" explica que revise usuario, clave y CompanyDB', () => {
    const txt = explicarError(401, { error: { code: -304, message: 'Fail to NONE-SSO login from SLD.' } })
    expect(txt).toMatch(/usuario, clave y CompanyDB/)
  })
})

describe('mensajes en español con el dato concreto (17/12)', () => {
  it('OF 774: recibo sin stock de un componente automático -> nombra el material, almacén y cantidad', async () => {
    const { mensajeClaro } = await import('../logica.mjs')
    const of = { ProductionOrderLines: [
      { LineNumber: 0, ItemNo: 'AISCAR0000014', ItemName: 'Presspahn 0,5 mm', BaseQuantity: 0.51, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Backflush' },
      { LineNumber: 1, ItemNo: 'PLACOB0000013', ItemName: 'Planchuela Cu', BaseQuantity: 11.5, Warehouse: 'ALM03', ProductionOrderIssueType: 'im_Manual' },
    ] }
    const r = { status: 400, data: { error: { code: '-5002', message: "Make sure that the consumed quantity of the component item would not cause the item's inventory to fall below zero  [IGE1.WhsCode][line: 1] , 'Production Order no: 774 Line: 1'  [Message 3559-7]" } } }
    const txt = mensajeClaro(r, { etapa: 'recibo', mov: { docNum: '774', cantidad: 2 }, of })
    expect(txt).toBe('Falta stock de AISCAR0000014 (Presspahn 0,5 mm) en ALM03 (el recibo necesita 1,02). Es de consumo automático: cargar stock en SAP y Reintentar.')
  })

  it('emisión sin stock, lote faltante, OF inexistente y login, en español', async () => {
    const { mensajeClaro, estadoOfEnPalabras } = await import('../logica.mjs')
    const emision = { itemCode: 'HIECHA0000002', nombre: 'Chapa negra', almacen: 'ALM03', cantidad: 0.95 }
    expect(mensajeClaro({ status: 400, data: { error: { code: '-10', message: 'Quantity falls into negative inventory  [DocumentLines.ItemCode][line: 1]' } } }, { etapa: 'emision', mov: {}, emision }))
      .toBe('Falta stock de HIECHA0000002 (Chapa negra) en ALM03 (la emisión necesita 0,95). Cargar stock en SAP y Reintentar.')
    expect(mensajeClaro({ status: 400, data: { error: { code: '-4014', message: 'Cannot add row without complete selection of batch/serial numbers' } } }, { etapa: 'emision', mov: {}, emision }))
      .toBe('HIECHA0000002 (Chapa negra) lleva lote en SAP: revisar el número y la cantidad cargados.')
    expect(mensajeClaro({ status: 404, data: { error: { code: '-2028', message: 'Entity with the specified value does not exist or the navigation property has no content.' } } }, { etapa: 'leer_of', mov: { docNum: '1005' } }))
      .toBe('La OF 1005 no existe en SAP. Descartar.')
    expect(mensajeClaro({ status: 401, data: { error: { code: '-304', message: 'Fail to NONE-SSO login from SLD.' } } }, {}))
      .toMatch(/usuario o la clave/)
    expect(estadoOfEnPalabras('boposClosed')).toBe('cerrada')
  })

  it('un error desconocido dice qué no pudo hacer y conserva el texto de SAP, corto', async () => {
    const { mensajeClaro } = await import('../logica.mjs')
    const txt = mensajeClaro({ status: 400, data: { error: { code: '-1', message: 'Something   unexpected' } } }, { etapa: 'recibo', mov: {} })
    expect(txt).toBe('SAP no dejó hacer el recibo: Something unexpected (código -1).')
  })
})

it('28/12 OF 1122: lote inexistente no se confunde con falta de stock', async () => {
  const { mensajeClaro } = await import('../logica.mjs')
  const r = (m) => ({ status: 400, data: { error: { code: '-5002', message: m } } })
  const ctx = { etapa: 'emision', mov: {}, emision: { itemCode: 'ALACOB0000001', almacen: 'ALM03', cantidad: 4.2 } }
  expect(mensajeClaro(r('480000112 - Batch/serial number 28/12 selected in row 1 does not exist; specify a valid batch/serial number'), ctx))
    .toBe('El lote "28/12" de ALACOB0000001 no existe en SAP. Corregir el número de lote en Logística: se manda solo al guardarlo.')
  expect(mensajeClaro(r('Otra cosa'), ctx)).toBe('SAP no dejó emitir ALACOB0000001: Otra cosa (código -5002).')
})
