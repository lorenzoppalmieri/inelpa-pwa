// ============================================================
// LÓGICA PURA DEL WORKER DE SAP (v2.73) — sin red, sin archivos.
//
// Arma los cuerpos que se mandan al Service Layer según el documento de ALAMO
// (Alcance_ServiceLayerSAP_INELPA) y clasifica las respuestas. Todo lo que
// decide algo vive acá para poder probarlo (sap-worker/__tests__).
//
//   Caso A: receta solo con componentes automáticos
//           -> POST /InventoryGenEntries (recibo) y SAP emite solo.
//   Caso B: receta con componentes manuales
//           -> POST /InventoryGenExits por cada componente manual pendiente
//              (con lote si lo maneja), y después el recibo.
// ============================================================

/** Tipo de documento base: 202 = orden de fabricación. */
export const BASE_OF = 202

/** Redondeo a 6 decimales (cantidades de SAP) sin basura de coma flotante. */
export const red6 = (n) => Math.round(n * 1e6) / 1e6

// ---- Comentarios: identifican el documento en SAP y evitan duplicados ----
// Si un envío se corta y no se sabe si llegó, antes de reintentar se busca en
// SAP un documento con este mismo comentario (ver worker.mjs).
export const comentarioRecibo = (mov) => `PWA REC ${mov.id}`
export const comentarioEmision = (mov, itemCode) => `PWA EMI ${mov.id} ${itemCode}`

/** Filtro OData por comentario exacto (las comillas simples se duplican). */
export const filtroComentario = (c) => `Comments eq '${String(c).replace(/'/g, "''")}'`

/** Cuerpo del RECIBO de producción (POST /InventoryGenEntries). */
export function armarRecibo(mov) {
  const linea = {
    BaseType: BASE_OF,
    BaseEntry: mov.docEntry,
    Quantity: red6(Number(mov.cantidad)),
    TransactionType: 'botrntComplete',
  }
  if (mov.almacen) linea.WarehouseCode = mov.almacen
  if (mov.lote) linea.BatchNumbers = [{ BatchNumber: mov.lote, Quantity: red6(Number(mov.cantidad)) }]
  if (mov.serie) linea.SerialNumbers = [{ InternalSerialNumber: mov.serie, Quantity: 1 }]
  return { DocDate: mov.fechaDoc, Comments: comentarioRecibo(mov), DocumentLines: [linea] }
}

/** Cuerpo de una EMISIÓN manual (POST /InventoryGenExits). */
export function armarEmision(mov, e) {
  const linea = {
    BaseType: BASE_OF,
    BaseEntry: mov.docEntry,
    BaseLine: e.baseLine,
    Quantity: red6(e.cantidad),
  }
  if (e.almacen) linea.WarehouseCode = e.almacen
  if (e.lote) linea.BatchNumbers = [{ BatchNumber: e.lote, Quantity: red6(e.cantidad) }]
  return { DocDate: mov.fechaDoc, Comments: comentarioEmision(mov, e.itemCode), DocumentLines: [linea] }
}

const esManual = (t) => /manual/i.test(String(t ?? ''))

/**
 * Qué componentes manuales hay que emitir antes del recibo.
 * @param mov movimiento de la cola (cantidad a recibir, lotes conocidos, emisiones ya hechas)
 * @param of  respuesta de GET /ProductionOrders(DocEntry)
 * @returns {{ emisiones: Array, faltanLote: string[] }}
 *
 * Por cada línea manual de la OF con algo pendiente (planificado - emitido):
 *   cantidad = mínimo entre lo pendiente y (cantidad base por unidad × unidades
 *   que se reciben). Así un recibo parcial (una tarea de 3 de una OF de 10)
 *   emite lo proporcional y no todo.
 * Si el componente maneja lote y no se conoce el lote, se informa en
 * faltanLote y NO se emite nada: SAP rechazaría la emisión.
 */
export function planEmisiones(mov, of) {
  const lineas = Array.isArray(of?.ProductionOrderLines) ? of.ProductionOrderLines : []
  const yaHechas = new Set((mov.emisiones ?? []).map((e) => e.itemCode))
  const conLote = new Set(mov.componentesConLote ?? [])
  const lotes = new Map((mov.lotesComponentes ?? []).map((l) => [l.itemCode, l.lote]))
  const emisiones = []
  const faltanLote = []
  for (const l of lineas) {
    if (!esManual(l.ProductionOrderIssueType)) continue
    if (l.ItemType && !/item/i.test(String(l.ItemType))) continue     // recursos (mano de obra) no se emiten
    if (yaHechas.has(l.ItemNo)) continue
    const pendiente = red6(Number(l.PlannedQuantity ?? 0) - Number(l.IssuedQuantity ?? 0))
    if (!(pendiente > 0)) continue
    const porUnidad = Number(l.BaseQuantity ?? 0)
    const cantidad = red6(porUnidad > 0 ? Math.min(pendiente, porUnidad * Number(mov.cantidad)) : pendiente)
    if (!(cantidad > 0)) continue
    const lote = lotes.get(l.ItemNo)
    if (conLote.has(l.ItemNo) && !lote) { faltanLote.push(l.ItemNo); continue }
    emisiones.push({ itemCode: l.ItemNo, baseLine: l.LineNumber, cantidad, almacen: l.Warehouse, lote: lote ?? undefined })
  }
  return { emisiones, faltanLote }
}

/** Mensaje y código de un error del Service Layer (v1 y v2 lo arman distinto). */
export function errorSap(data) {
  const e = data?.error
  if (!e) return { codigo: undefined, mensaje: undefined }
  const mensaje = typeof e.message === 'string' ? e.message : e.message?.value
  return { codigo: e.code != null ? String(e.code) : undefined, mensaje }
}

/**
 * Qué hacer con una respuesta fallida.
 *   'sesion'     -> volver a hacer /Login y repetir una vez
 *   'reintentar' -> problema técnico (red, SAP caído): se reintenta solo, con espera creciente
 *   'negocio'    -> SAP lo rechazó por los datos (stock, lote, período cerrado...): queda en
 *                   error hasta que alguien lo corrija y toque "Reintentar" en la PWA
 */
/**
 * El Service Layer está publicado detrás de un proxy (Cloudflare / Apache de
 * Seidor). Si la IP pública de la PC no está habilitada, la respuesta es un 403
 * en HTML, sin código de SAP: no es un rechazo de SAP por los datos.
 */
export function esBloqueoDeAcceso(status, data) {
  if (status !== 403) return false
  const { codigo, mensaje } = errorSap(data)
  return !codigo && (!mensaje || /<html|<!doctype|forbidden/i.test(mensaje))
}

export function clasificarError(status, data) {
  const { codigo, mensaje } = errorSap(data)
  const txt = `${codigo ?? ''} ${mensaje ?? ''}`.toLowerCase()
  // Bloqueo del proxy: es de infraestructura, se reintenta solo (no queda en error).
  if (esBloqueoDeAcceso(status, data)) return 'reintentar'
  if (status === 401 || codigo === '301' || /invalid session|session (has )?(timed out|expired)|sesi[oó]n (vencida|expirada|inv[aá]lida)/i.test(txt)) return 'sesion'
  if (status === 0 || status === 408 || status === 429 || status >= 500) return 'reintentar'
  return 'negocio'
}

/** Texto para la planificadora a partir del error de SAP. */
export function explicarError(status, data, contexto = '') {
  if (esBloqueoDeAcceso(status, data)) {
    return `${contexto ? contexto + ': ' : ''}Acceso bloqueado antes de llegar a SAP (HTTP 403). La IP pública de esta PC no está habilitada en el Service Layer: pedir a ALAMO / Seidor que la habiliten.`
  }
  const { codigo, mensaje: crudo } = errorSap(data)
  // Una página HTML (error de un proxy) no sirve como mensaje: se resume.
  const mensaje = crudo && /<html|<!doctype/i.test(crudo) ? `respuesta no es de SAP (HTTP ${status})` : crudo
  const base = mensaje || (status ? `HTTP ${status}` : 'Sin respuesta de SAP')
  let pista = ''
  if (codigo === '-5002' || /fall below zero|inventario|negative/i.test(base)) pista = ' · Falta stock de un componente en SAP.'
  else if (/batch|lote/i.test(base)) pista = ' · Revisar el lote informado.'
  else if (/serial|serie/i.test(base)) pista = ' · Revisar el número de serie.'
  else if (/period|período|posting/i.test(base)) pista = ' · El período contable puede estar cerrado.'
  else if (/NONE-SSO|DB Credentials|user name or password|usuario o contrase/i.test(base)) pista = ' · SAP no aceptó el inicio de sesión: revisar usuario, clave y CompanyDB (sapCompanyDB) en config.json. Ojo: varios intentos fallidos pueden bloquear al usuario.'
  return `${contexto ? contexto + ': ' : ''}${base}${pista}`.slice(0, 1000)
}
