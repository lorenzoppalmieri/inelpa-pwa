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
  const lotes = e.lotes?.length ? e.lotes : e.lote ? [{ lote: e.lote, cantidad: e.cantidad }] : []
  if (lotes.length) linea.BatchNumbers = lotes.map((l) => ({ BatchNumber: l.lote, Quantity: red6(l.cantidad) }))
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
  // v2.93: lotes cargados en la PWA, con la cantidad REAL usada de cada uno. Los
  // que no traen cantidad (parte activa, ficha de laboratorio) valen si no hay otro.
  const lotes = new Map()
  for (const l of mov.lotesComponentes ?? []) lotes.set(l.itemCode, [...(lotes.get(l.itemCode) ?? []), l])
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
    const cargados = lotes.get(l.ItemNo) ?? []
    const conCantidad = cargados.filter((x) => Number(x.cantidad) > 0).map((x) => ({ lote: x.lote, cantidad: Number(x.cantidad) }))
    if (conCantidad.length) {
      emisiones.push({ itemCode: l.ItemNo, nombre: l.ItemName ?? undefined, baseLine: l.LineNumber, almacen: l.Warehouse,
        cantidad: red6(conCantidad.reduce((s, x) => s + x.cantidad, 0)), lotes: conCantidad, lote: conCantidad.map((x) => x.lote).join(', ') })
      continue
    }
    const lote = cargados[0]?.lote
    if (conLote.has(l.ItemNo) && !lote) { faltanLote.push(l.ItemNo); continue }
    emisiones.push({ itemCode: l.ItemNo, nombre: l.ItemName ?? undefined, baseLine: l.LineNumber, cantidad, almacen: l.Warehouse, lote: lote ?? undefined })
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


// ============================================================
// MENSAJES EN ESPAÑOL (17/12/2026)
// Lo que ve Planificación en "Envíos a SAP": corto, en español y con el dato
// concreto (qué material, en qué almacén, cuánto). El texto original de SAP
// queda igual en el detalle "▾ Envío" (sap_mov_intentos).
// ============================================================
const fmt = (n) => Number(n).toLocaleString('es-AR', { maximumFractionDigits: 3 })
const conNombre = (codigo, nombre) => (nombre ? `${codigo} (${String(nombre).trim().slice(0, 50)})` : codigo)

const ESTADO_OF = {
  boposclosed: 'cerrada', boposcancelled: 'cancelada', boposplanned: 'planificada (sin liberar)', boposreleased: 'liberada',
}
/** Estado de la OF de SAP en palabras. */
export const estadoOfEnPalabras = (e) => ESTADO_OF[String(e ?? '').toLowerCase()] ?? String(e ?? 'desconocido')

/**
 * Línea de la OF que nombra SAP en "Production Order no: 774 Line: 1".
 * SAP cuenta desde 1; en el Service Layer LineNumber empieza en 0.
 */
export function lineaDeOf(of, n) {
  const lineas = Array.isArray(of?.ProductionOrderLines) ? of.ProductionOrderLines : []
  if (!(n >= 1)) return null
  return lineas.find((l) => Number(l.VisualOrder) === n - 1)
    ?? lineas.find((l) => Number(l.LineNumber) === n - 1)
    ?? lineas[n - 1] ?? null
}

const LOTE_INEXISTENTE = /Batch\/serial number (.+?) selected.*does not exist/i
export const loteInexistente = (r) => LOTE_INEXISTENTE.test(String(errorSap(r?.data).mensaje ?? ''))

/** SAP no deja contabilizar con una fecha anterior al último documento de la serie (10000431). */
export function esFechaAnterior(r) {
  return /10000431|later posting date/i.test(String(errorSap(r?.data).mensaje ?? ''))
}

/** Fecha de hoy en Argentina, AAAA-MM-DD. */
export const hoyArgentina = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' })

/** Componentes automáticos de la OF y cuánto consume este recibo, por artículo y almacén. */
export function consumoAutomatico(mov, of) {
  const m = new Map()
  for (const l of Array.isArray(of?.ProductionOrderLines) ? of.ProductionOrderLines : []) {
    if (!/backflush/i.test(String(l.ProductionOrderIssueType ?? ''))) continue
    if (l.ItemType && !/item/i.test(String(l.ItemType))) continue
    const necesita = red6(Number(l.BaseQuantity ?? 0) * Number(mov.cantidad ?? 1))
    if (!(necesita > 0)) continue
    const k = `${l.ItemNo}|${l.Warehouse}`
    const x = m.get(k) ?? { itemCode: l.ItemNo, nombre: l.ItemName, almacen: l.Warehouse, necesita: 0 }
    x.necesita = red6(x.necesita + necesita)
    m.set(k, x)
  }
  return [...m.values()]
}

/**
 * Mensaje para la planificadora a partir de una respuesta fallida de SAP.
 * @param r   { status, data }
 * @param ctx { etapa: 'leer_of' | 'emision' | 'recibo', mov, of?, emision? }
 */
export function mensajeClaro(r, ctx = {}) {
  const { status, data } = r ?? {}
  const { codigo, mensaje } = errorSap(data)
  const txt = String(mensaje ?? '')
  const mov = ctx.mov ?? {}
  const of = `OF ${mov.docNum ?? mov.docEntry ?? '?'}`

  if (esBloqueoDeAcceso(status, data)) return 'SAP bloqueó la conexión: la IP de la PC del worker no está habilitada. Avisar a ALAMO / Seidor.'
  if (status === 0) return 'Sin conexión con SAP. Se reintenta solo.'
  if (status >= 500 || status === 408 || status === 429) return `SAP no respondió (HTTP ${status}). Se reintenta solo.`
  if (/NONE-SSO|DB Credentials|user name or password/i.test(txt)) return 'SAP rechazó el usuario o la clave del worker. Revisar config.json.'

  if (ctx.etapa === 'leer_of' && (codigo === '-2028' || /does not exist/i.test(txt))) {
    return `La ${of} no existe en SAP. Descartar.`
  }

  // El lote cargado no existe en SAP. (28/12, OF 1122: SAP usa el mismo código
  // -5002 que para la falta de stock, así que manda el texto.)
  const lm = LOTE_INEXISTENTE.exec(txt)
  if (lm) {
    const hay = !ctx.lotesSap ? '' : ctx.lotesSap.length ? ` Lotes cargados en SAP: ${ctx.lotesSap.join(', ')}.` : ' SAP no tiene ningún lote cargado para ese artículo.'
    const art = ctx.emision ? conNombre(ctx.emision.itemCode, ctx.emision.nombre) : mov.itemCode ?? 'ese artículo'
    return `El lote "${lm[1]}" de ${art} no existe en SAP. Corregir el número de lote${ctx.etapa === 'emision' ? ' en Logística: se manda solo al guardarlo' : ' y Reintentar'}.${hay}`
  }

  // Recibo: SAP consume los componentes AUTOMÁTICOS y a uno le falta stock.
  if ((codigo === '-5002' && ctx.etapa !== 'emision') || /fall below zero/i.test(txt) || (ctx.etapa === 'recibo' && ctx.faltantes?.length)) {
    // Faltantes comprobados contra el stock de SAP: se listan todos juntos.
    if (ctx.faltantes?.length) {
      const lista = ctx.faltantes.map((f) => `${conNombre(f.itemCode, f.nombre)}: necesita ${fmt(f.necesita)}, hay ${fmt(f.hay)}`).join('; ')
      return `Falta stock en ${ctx.faltantes[0].almacen} de consumo automático: ${lista}. Cargar stock en SAP y Reintentar.`
    }
    // OJO: el texto trae DOS números: "[IGE1.WhsCode][line: 4]" (renglón del
    // recibo) y "Production Order no: 877 Line: 6" (línea de la OF). Vale el segundo.
    const m = /Production Order no:\s*\d+\s+Line:\s*(\d+)/i.exec(txt)
    const l = m ? lineaDeOf(ctx.of, Number(m[1])) : null
    if (l) {
      const necesita = Number(l.BaseQuantity) > 0 ? Number(l.BaseQuantity) * Number(mov.cantidad ?? 1) : null
      return `Falta stock de ${conNombre(l.ItemNo, l.ItemName)} en ${l.Warehouse ?? 'el almacén'}`
        + `${necesita ? ` (el recibo necesita ${fmt(necesita)})` : ''}. Es de consumo automático: cargar stock en SAP y Reintentar.`
    }
    return 'Falta stock de un componente de consumo automático. Cargar stock en SAP y Reintentar.'
  }

  if (esFechaAnterior(r)) return 'SAP no aceptó la fecha: ya hay un documento con fecha posterior. Reintentar.'

  // Emisión manual sin stock. (El código -10 solo no alcanza: SAP lo usa para varios errores.)
  if (/negative inventory/i.test(txt)) {
    const e = ctx.emision
    if (e) return `Falta stock de ${conNombre(e.itemCode, e.nombre)} en ${e.almacen ?? 'el almacén'} (la emisión necesita ${fmt(e.cantidad)}). Cargar stock en SAP y Reintentar.`
    return 'Falta stock de un componente. Cargar stock en SAP y Reintentar.'
  }

  // Lote o serie sin indicar.
  if (codigo === '-4014' || /batch\/serial|batch number|serial number/i.test(txt)) {
    if (ctx.emision) return `${conNombre(ctx.emision.itemCode, ctx.emision.nombre)} lleva lote en SAP: revisar el número y la cantidad cargados.`
    return `${mov.itemCode ?? 'El artículo'} lleva lote o serie en SAP y no se indicó. Cargarlo en la tarea y Reintentar.`
  }

  if (/period|posting date/i.test(txt)) return 'El período contable de esa fecha está cerrado en SAP. Abrirlo y Reintentar.'

  const etapa = ctx.etapa === 'leer_of' ? `leer la ${of}`
    : ctx.etapa === 'emision' ? `emitir ${ctx.emision?.itemCode ?? 'un componente'}`
      : ctx.etapa === 'recibo' ? 'hacer el recibo' : 'enviar a SAP'
  const original = txt && !/<html|<!doctype/i.test(txt) ? txt.replace(/\s+/g, ' ').trim().slice(0, 180) : `HTTP ${status}`
  return `SAP no dejó ${etapa}: ${original}${codigo ? ` (código ${codigo})` : ''}.`
}
