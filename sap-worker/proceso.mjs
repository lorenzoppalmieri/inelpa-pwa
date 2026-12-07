// ============================================================
// PROCESO DE UN MOVIMIENTO CONTRA SAP (v2.73)
//
// Separado de worker.mjs para poder probarlo con un SAP simulado
// (sap-worker/__tests__/proceso.test.mjs). `sl` es cualquier objeto con
// pedir(metodo, ruta, cuerpo) -> { status, data } (ServiceLayer en la vida real).
// ============================================================
import {
  armarEmision, armarRecibo, clasificarError, comentarioEmision, comentarioRecibo, errorSap,
  explicarError, filtroComentario, planEmisiones,
} from './logica.mjs'

/** Busca un documento por su comentario. Devuelve {DocEntry, DocNum} o null. Tira si no pudo consultar. */
export async function buscarPorComentario(sl, recurso, comentario) {
  const r = await sl.pedir('GET', `/${recurso}?$select=DocEntry,DocNum&$filter=${encodeURIComponent(filtroComentario(comentario))}`)
  if (r.status !== 200) throw new Error(explicarError(r.status, r.data, `Verificar ${recurso}`))
  return Array.isArray(r.data?.value) && r.data.value.length ? r.data.value[0] : null
}

function fallo(r, contexto, emisiones) {
  const tipo = clasificarError(r.status, r.data)
  const { codigo } = errorSap(r.data)
  return {
    resultado: tipo === 'negocio' ? 'error' : 'reintentar',
    errorCodigo: codigo ?? (r.status ? `HTTP ${r.status}` : 'SIN_RED'),
    errorMensaje: explicarError(r.status, r.data, contexto),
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
    errorMensaje: `No se pudo verificar en SAP si ${que} ya se había hecho en un intento anterior. Revisarlo en SAP; si no está, tocar Reintentar.`,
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
  if (rOf.status !== 200) return fallo(rOf, `Leer la OF ${mov.docNum ?? mov.docEntry}`, emisiones)
  const estadoOf = String(rOf.data?.ProductionOrderStatus ?? '')
  if (estadoOf && !/released|liberad/i.test(estadoOf)) {
    return { resultado: 'error', errorCodigo: 'OF_NO_LIBERADA', emisiones,
      errorMensaje: `La OF ${mov.docNum ?? mov.docEntry} no está liberada en SAP (estado: ${estadoOf}).` }
  }

  // Caso B: componentes manuales pendientes.
  const plan = planEmisiones({ ...mov, emisiones }, rOf.data)
  if (plan.faltanLote.length) {
    return { resultado: 'error', errorCodigo: 'FALTA_LOTE', emisiones,
      errorMensaje: `Componentes de emisión manual sin lote conocido: ${plan.faltanLote.join(', ')}. Emitilos a mano en SAP (o cargá el lote en la PWA) y tocá Reintentar.` }
  }
  for (const e of plan.emisiones) {
    if (verificar) {
      try {
        const ya = await buscarPorComentario(sl, 'InventoryGenExits', comentarioEmision(mov, e.itemCode))
        if (ya) { emisiones.push({ itemCode: e.itemCode, lote: e.lote ?? null, cantidad: e.cantidad, docEntry: ya.DocEntry, docNum: ya.DocNum }); continue }
      } catch { return incierto(`la emisión de ${e.itemCode}`) }
    }
    const r = await sl.pedir('POST', '/InventoryGenExits', armarEmision(mov, e))
    if (r.status !== 201 && r.status !== 200) return fallo(r, `Emisión de ${e.itemCode}`, emisiones)
    emisiones.push({ itemCode: e.itemCode, lote: e.lote ?? null, cantidad: e.cantidad, docEntry: r.data?.DocEntry, docNum: r.data?.DocNum })
    log(`  emisión ${e.itemCode} x ${e.cantidad}${e.lote ? ` lote ${e.lote}` : ''}: DocNum ${r.data?.DocNum}`)
  }

  // Caso A (y cierre del B): el recibo.
  const r = await sl.pedir('POST', '/InventoryGenEntries', armarRecibo(mov))
  if (r.status === 201 || r.status === 200) {
    return { resultado: 'ok', sapDocEntry: r.data?.DocEntry, sapDocNum: r.data?.DocNum, emisiones }
  }
  return fallo(r, 'Recibo', emisiones)
}

