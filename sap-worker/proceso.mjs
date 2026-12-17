// ============================================================
// PROCESO DE UN MOVIMIENTO CONTRA SAP (v2.73)
//
// Separado de worker.mjs para poder probarlo con un SAP simulado
// (sap-worker/__tests__/proceso.test.mjs). `sl` es cualquier objeto con
// pedir(metodo, ruta, cuerpo) -> { status, data } (ServiceLayer en la vida real).
// ============================================================
import {
  armarEmision, armarRecibo, clasificarError, comentarioEmision, comentarioRecibo, errorSap,
  estadoOfEnPalabras, explicarError, filtroComentario, mensajeClaro, planEmisiones,
} from './logica.mjs'

/** Busca un documento por su comentario. Devuelve {DocEntry, DocNum} o null. Tira si no pudo consultar. */
export async function buscarPorComentario(sl, recurso, comentario) {
  const r = await sl.pedir('GET', `/${recurso}?$select=DocEntry,DocNum&$filter=${encodeURIComponent(filtroComentario(comentario))}`)
  if (r.status !== 200) throw new Error(explicarError(r.status, r.data, `Verificar ${recurso}`))
  return Array.isArray(r.data?.value) && r.data.value.length ? r.data.value[0] : null
}

/** SAP B1 marca los sí/no como 'tYES' / 'tNO' (Service Layer). */
const esSi = (v) => v === true || /^(tyes|y|yes)$/i.test(String(v ?? ''))

/** ctx: { etapa: 'leer_of' | 'emision' | 'recibo', mov, of?, emision? } (ver mensajeClaro). */
function fallo(r, ctx, emisiones) {
  const tipo = clasificarError(r.status, r.data)
  const { codigo } = errorSap(r.data)
  return {
    resultado: tipo === 'negocio' ? 'error' : 'reintentar',
    errorCodigo: codigo ?? (r.status ? `HTTP ${r.status}` : 'SIN_RED'),
    errorMensaje: mensajeClaro(r, ctx),
    emisiones,
  }
}

/** Procesa UN movimiento contra SAP. Devuelve lo que se informa a Supabase. */
export async function procesar(sl, mov, log) {
  const emisiones = [...(mov.emisiones ?? [])]
  // intentos > 1: hubo un intento anterior que pudo haber llegado a SAP sin que
  // nos enteráramos (se cortó la red, se apagó la PC). Antes de mandar, se busca.
  const verificar = Number(mov.intentos) > 1
  const incierto = (que) => ({
    resultado: 'incierto', emisiones,
    errorMensaje: `No se pudo comprobar en SAP si ${que} ya estaba hecho. Revisarlo en SAP; si no está, Reintentar.`,
  })

  if (verificar) {
    try {
      const ya = await buscarPorComentario(sl, 'InventoryGenEntries', comentarioRecibo(mov))
      if (ya) {
        log(`  recibo ya existía en SAP (DocNum ${ya.DocNum}): se marca como hecho`)
        return { resultado: 'ok', sapDocEntry: ya.DocEntry, sapDocNum: ya.DocNum, emisiones }
      }
    } catch { return incierto('el recibo') }
  }

  // La OF en SAP: estado y líneas (para las emisiones manuales).
  const rOf = await sl.pedir('GET', `/ProductionOrders(${Number(mov.docEntry)})?$select=AbsoluteEntry,DocumentNumber,ProductionOrderStatus,ProductionOrderLines`)
  if (rOf.status !== 200) return fallo(rOf, { etapa: 'leer_of', mov }, emisiones)
  const estadoOf = String(rOf.data?.ProductionOrderStatus ?? '')
  if (estadoOf && !/released|liberad/i.test(estadoOf)) {
    return { resultado: 'error', errorCodigo: 'OF_NO_LIBERADA', emisiones,
      errorMensaje: `La OF ${mov.docNum ?? mov.docEntry} está ${estadoOfEnPalabras(estadoOf)} en SAP: no admite recibos. Descartar o liberarla en SAP.` }
  }

  // Caso B: componentes manuales pendientes.
  const plan = planEmisiones({ ...mov, emisiones }, rOf.data)

  // Componentes manuales que llevan LOTE (o serie) en SAP: los emite INELPA a mano
  // en SAP (decisión 17/12/2026: "lo resolvemos en SAP"), porque SAP exige saber
  // qué lote se consumió y la PWA no lo pide. El worker no los emite ni frena el
  // recibo por ellos: los deja anotados para que se vean en la PWA.
  // Quién lleva lote lo dice SAP (la copia de la PWA puede no tener al insumo,
  // ej. PLACOB0000013 en la OF 774).
  const aMano = [...plan.faltanLote]
  for (const e of plan.emisiones.filter((x) => !x.lote)) {
    const ri = await sl.pedir('GET', `/Items('${encodeURIComponent(String(e.itemCode).replace(/'/g, "''"))}')?$select=ItemCode,ManageBatchNumbers,ManageSerialNumbers`)
    if (ri.status === 200 && (esSi(ri.data?.ManageBatchNumbers) || esSi(ri.data?.ManageSerialNumbers))) {
      if (!aMano.includes(e.itemCode)) aMano.push(e.itemCode)
    }
    // Si no se pudo leer el artículo se sigue: SAP rechazará la emisión con su propio mensaje.
  }
  for (const code of aMano) {
    if (!emisiones.some((x) => x.itemCode === code)) emisiones.push({ itemCode: code, aMano: true })
  }
  if (aMano.length) log(`  con lote en SAP, para emitir a mano en SAP: ${aMano.join(', ')}`)

  for (const e of plan.emisiones.filter((x) => !aMano.includes(x.itemCode))) {
    if (verificar) {
      try {
        const ya = await buscarPorComentario(sl, 'InventoryGenExits', comentarioEmision(mov, e.itemCode))
        if (ya) { emisiones.push({ itemCode: e.itemCode, lote: e.lote ?? null, cantidad: e.cantidad, docEntry: ya.DocEntry, docNum: ya.DocNum }); continue }
      } catch { return incierto(`la emisión de ${e.itemCode}`) }
    }
    const r = await sl.pedir('POST', '/InventoryGenExits', armarEmision(mov, e))
    if (r.status !== 201 && r.status !== 200) return fallo(r, { etapa: 'emision', mov, of: rOf.data, emision: e }, emisiones)
    emisiones.push({ itemCode: e.itemCode, lote: e.lote ?? null, cantidad: e.cantidad, docEntry: r.data?.DocEntry, docNum: r.data?.DocNum })
    log(`  emisión ${e.itemCode} x ${e.cantidad}${e.lote ? ` lote ${e.lote}` : ''}: DocNum ${r.data?.DocNum}`)
  }

  // Caso A (y cierre del B): el recibo.
  // 17/12: el lote / serie del producto se manda solo si SAP lo maneja para ese
  // artículo (la tarea puede traer un lote cargado para un artículo sin lote en
  // SAP, y SAP rechazaría el recibo). Si SAP no contesta, se manda lo que hay.
  let movRecibo = mov
  const rp = await sl.pedir('GET', `/Items('${encodeURIComponent(String(mov.itemCode).replace(/'/g, "''"))}')?$select=ItemCode,ManageBatchNumbers,ManageSerialNumbers`)
  if (rp.status === 200 && rp.data && 'ManageBatchNumbers' in rp.data) {
    const conLote = esSi(rp.data.ManageBatchNumbers)
    const conSerie = esSi(rp.data.ManageSerialNumbers)
    if (conLote && !mov.lote) {
      return { resultado: 'error', errorCodigo: 'FALTA_LOTE', emisiones,
        errorMensaje: `${mov.itemCode} lleva lote en SAP y la tarea no tiene lote. Cargarlo en la tarea y Reintentar.` }
    }
    if (conSerie && !mov.serie) {
      return { resultado: 'error', errorCodigo: 'FALTA_SERIE', emisiones,
        errorMensaje: `${mov.itemCode} lleva número de serie en SAP y no se informó. Revisar la ficha de laboratorio y Reintentar.` }
    }
    movRecibo = { ...mov, lote: conLote ? mov.lote : null, serie: conSerie ? mov.serie : null }
  }
  const r = await sl.pedir('POST', '/InventoryGenEntries', armarRecibo(movRecibo))
  if (r.status === 201 || r.status === 200) {
    return { resultado: 'ok', sapDocEntry: r.data?.DocEntry, sapDocNum: r.data?.DocNum, emisiones }
  }
  return fallo(r, { etapa: 'recibo', mov, of: rOf.data }, emisiones)
}

