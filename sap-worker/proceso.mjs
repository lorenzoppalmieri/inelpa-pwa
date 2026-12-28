// ============================================================
// PROCESO DE UN MOVIMIENTO CONTRA SAP (v2.73)
//
// Separado de worker.mjs para poder probarlo con un SAP simulado
// (sap-worker/__tests__/proceso.test.mjs). `sl` es cualquier objeto con
// pedir(metodo, ruta, cuerpo) -> { status, data } (ServiceLayer en la vida real).
// ============================================================
import {
  armarEmision, armarRecibo, clasificarError, comentarioEmision, comentarioRecibo, consumoAutomatico, errorSap, esFechaAnterior,
  estadoOfEnPalabras, explicarError, filtroComentario, hoyArgentina, loteInexistente, mensajeClaro, planEmisiones,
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

/**
 * Manda un documento con el día real de la producción. Si SAP ya tiene uno con
 * fecha posterior no lo acepta nunca más (28/12: OF 1054, 772 y 774, reintentadas
 * otro día quedaban trabadas para siempre): se manda con la fecha de hoy. No hay
 * riesgo de duplicar: el primer envío fue rechazado. El día real queda en la PWA.
 */
async function enviar(sl, ruta, cuerpo, log) {
  const r = await sl.pedir('POST', ruta, cuerpo)
  const hoy = hoyArgentina()
  if (!esFechaAnterior(r) || cuerpo.DocDate === hoy) return r
  log(`  SAP ya tiene documentos posteriores al ${cuerpo.DocDate}: se manda con fecha ${hoy}`)
  return sl.pedir('POST', ruta, { ...cuerpo, DocDate: hoy })
}

/**
 * SAP frena en el PRIMER componente sin stock. Se consulta el stock de todos los
 * automáticos para informar la lista completa y no ir de a uno.
 */
async function buscarFaltantes(sl, mov, of) {
  const out = []
  for (const c of consumoAutomatico(mov, of)) {
    const r = await sl.pedir('GET', `/Items('${encodeURIComponent(String(c.itemCode).replace(/'/g, "''"))}')?$select=ItemCode,ItemWarehouseInfoCollection`)
    const alm = r.status === 200 && Array.isArray(r.data?.ItemWarehouseInfoCollection)
      ? r.data.ItemWarehouseInfoCollection.find((w) => w.WarehouseCode === c.almacen) : null
    if (!alm || alm.InStock == null) continue // sin dato: no se afirma nada
    if (Number(alm.InStock) < c.necesita) out.push({ ...c, hay: Number(alm.InStock) })
  }
  return out
}

/**
 * EMISIÓN de un componente (v2.95): la dispara Logística al entregar, separada
 * del recibo. Usa los lotes y cantidades cargados en la PWA.
 */
async function procesarEmision(sl, mov, log) {
  const error = (errorCodigo, errorMensaje) => ({ resultado: 'error', errorCodigo, errorMensaje, emisiones: null })
  if (Number(mov.intentos) > 1) {
    try {
      const ya = await buscarPorComentario(sl, 'InventoryGenExits', comentarioEmision(mov, mov.itemCode))
      if (ya) {
        log(`  la emisión ya existía en SAP (DocNum ${ya.DocNum}): se marca como hecha`)
        return { resultado: 'ok', sapDocEntry: ya.DocEntry, sapDocNum: ya.DocNum, emisiones: null }
      }
    } catch {
      return { resultado: 'incierto', emisiones: null, errorMensaje: 'No se pudo comprobar en SAP si la emisión ya estaba hecha. Revisarlo en SAP; si no está, Reintentar.' }
    }
  }
  const rOf = await sl.pedir('GET', `/ProductionOrders(${Number(mov.docEntry)})?$select=AbsoluteEntry,DocumentNumber,ProductionOrderStatus,ProductionOrderLines`)
  if (rOf.status !== 200) return fallo(rOf, { etapa: 'leer_of', mov }, null)
  const estadoOf = String(rOf.data?.ProductionOrderStatus ?? '')
  if (estadoOf && !/released|liberad/i.test(estadoOf)) {
    return error('OF_NO_LIBERADA', `La OF ${mov.docNum ?? mov.docEntry} está ${estadoOfEnPalabras(estadoOf)} en SAP: no admite emisiones.`)
  }
  const lineas = (rOf.data?.ProductionOrderLines ?? []).filter((l) => l.ItemNo === mov.itemCode)
  if (!lineas.length) return error('NO_ESTA_EN_OF', `${mov.itemCode} no figura en la OF ${mov.docNum ?? mov.docEntry} de SAP. Descartar.`)
  const manuales = lineas.filter((l) => /manual/i.test(String(l.ProductionOrderIssueType ?? '')))
  if (!manuales.length) return error('ES_AUTOMATICO', `${mov.itemCode} es de consumo automático: SAP lo descuenta solo con el recibo. Descartar.`)
  const l = manuales.find((x) => Number(x.PlannedQuantity ?? 0) - Number(x.IssuedQuantity ?? 0) > 1e-6)
  if (!l) {
    log('  ya estaba todo emitido en SAP: no se repite')
    return { resultado: 'ok', sapDocEntry: null, sapDocNum: null, emisiones: null }
  }
  const lotes = (mov.lotesComponentes ?? []).map((x) => ({ lote: x.lote, cantidad: Number(x.cantidad) })).filter((x) => x.lote && x.cantidad > 0)
  if (!lotes.length) return error('FALTA_LOTE', `Falta el lote de ${mov.itemCode}. Lo carga Logística.`)
  const e = { itemCode: mov.itemCode, nombre: l.ItemName ?? undefined, baseLine: l.LineNumber, almacen: l.Warehouse, lotes, cantidad: lotes.reduce((s, x) => s + x.cantidad, 0) }
  const r = await enviar(sl, '/InventoryGenExits', armarEmision(mov, e), log)
  if (r.status !== 201 && r.status !== 200) {
    // v3.00: si el lote no existe, se dice cuáles hay en SAP para ese artículo.
    let lotesSap
    if (loteInexistente(r)) {
      const q = await sl.pedir('GET', `/BatchNumberDetails?$select=Batch&$filter=${encodeURIComponent(`ItemCode eq '${String(mov.itemCode).replace(/'/g, "''")}'`)}&$orderby=DocEntry desc&$top=8`)
      if (q.status === 200 && Array.isArray(q.data?.value)) lotesSap = [...new Set(q.data.value.map((x) => x.Batch).filter(Boolean))]
    }
    return fallo(r, { etapa: 'emision', mov, of: rOf.data, emision: e, lotesSap }, null)
  }
  return { resultado: 'ok', sapDocEntry: r.data?.DocEntry, sapDocNum: r.data?.DocNum, emisiones: null }
}

/** Procesa UN movimiento contra SAP. Devuelve lo que se informa a Supabase. */
export async function procesar(sl, mov, log) {
  if (mov.tipo === 'emision') return procesarEmision(sl, mov, log)
  // Lo anotado «a mano» se recalcula en cada intento contra lo emitido en SAP: si
  // ya lo emitieron, el aviso desaparece (28/12, OF 1113).
  const emisiones = (mov.emisiones ?? []).filter((e) => !e.aMano)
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
  const plan = planEmisiones({ ...mov, emisiones, componentesConLote: [] }, rOf.data)
  // v2.95: lo que Logística ya emitió para esta tarea. Se mira por tarea y no solo
  // por el saldo de SAP: si usó 22 de 23, queda saldo pero no hay nada que esperar.
  const emitidos = new Set(mov.emitidos ?? [])
  plan.emisiones = plan.emisiones.filter((e) => !emitidos.has(e.itemCode))

  // v2.93 (decisión del 28/12/2026): el lote de los componentes manuales se carga
  // en la PWA, siempre Logística, y su emisión sale al entregar (v2.95). Si falta
  // alguna, el recibo espera y vuelve solo a la cola cuando esa emisión entra. Lo
  // que ya se emitió a mano en SAP no figura como pendiente y no frena.
  // Quién lleva lote lo dice SAP; si no contesta, vale la copia de la PWA.
  const faltan = []
  for (const e of plan.emisiones.filter((x) => !x.lote)) {
    const ri = await sl.pedir('GET', `/Items('${encodeURIComponent(String(e.itemCode).replace(/'/g, "''"))}')?$select=ItemCode,ManageBatchNumbers,ManageSerialNumbers`)
    const lleva = ri.status === 200 && ri.data && 'ManageBatchNumbers' in ri.data
      ? esSi(ri.data.ManageBatchNumbers) || esSi(ri.data.ManageSerialNumbers)
      : (mov.componentesConLote ?? []).includes(e.itemCode)
    if (lleva) faltan.push(e.nombre ? `${e.itemCode} (${String(e.nombre).slice(0, 40)})` : e.itemCode)
  }
  if (faltan.length) {
    return { resultado: 'error', errorCodigo: 'FALTA_LOTE_COMP', emisiones,
      errorMensaje: `Espera la emisión de Logística: ${faltan.join('; ')}. Cuando entre a SAP, este recibo se manda solo.` }
  }

  for (const e of plan.emisiones) {
    if (verificar) {
      try {
        const ya = await buscarPorComentario(sl, 'InventoryGenExits', comentarioEmision(mov, e.itemCode))
        if (ya) { emisiones.push({ itemCode: e.itemCode, lote: e.lote ?? null, cantidad: e.cantidad, docEntry: ya.DocEntry, docNum: ya.DocNum }); continue }
      } catch { return incierto(`la emisión de ${e.itemCode}`) }
    }
    const r = await enviar(sl, '/InventoryGenExits', armarEmision(mov, e), log)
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
  const r = await enviar(sl, '/InventoryGenEntries', armarRecibo(movRecibo), log)
  if (r.status === 201 || r.status === 200) {
    return { resultado: 'ok', sapDocEntry: r.data?.DocEntry, sapDocNum: r.data?.DocNum, emisiones }
  }
  const sinStock = /below zero|negative inventory/i.test(String(errorSap(r.data).mensaje ?? ''))
  const faltantes = sinStock ? await buscarFaltantes(sl, mov, rOf.data) : []
  return fallo(r, { etapa: 'recibo', mov, of: rOf.data, faltantes }, emisiones)
}

