import type { ArticuloSap, OrdenProduccion, Tarea } from '../types'
import { areaDemora, esReparacion } from '../types'
import { esOfSap } from './saldoOF'
import { sectorSugeridoSap } from './sectorSap'

// ============================================================
// LOTE DE LA PIEZA FABRICADA (v2.70)
//
// Para dar de alta en SAP un semielaborado que maneja lote, el recibo de
// producción lleva el número de lote. Lo carga el OPERARIO al finalizar la
// tarea (decisión de Lorenzo, 30/11/2026). La regla de cuándo se pide vive
// acá, sola, para que la tarjeta del operario y cualquier otra pantalla
// pregunten lo mismo.
//
// Se pide si:
//   · la tarea es de una OF de SAP (las OF cargadas a mano no van a SAP);
//   · el artículo de la OF maneja lote en SAP (dato del maestro de artículos);
//   · la tarea es de la ETAPA que fabrica la pieza. Pintar una cuba es otra
//     tarea de la misma OF, pero el lote ya lo puso quien la soldó. Si SAP no
//     dice qué sector la fabrica, se pide en todas las etapas.
//
// NO se pide lote de los componentes que se consumen: eso queda para cuando
// ALAMO mande qué componentes son de emisión manual.
// ============================================================

/** Largo máximo de un número de lote en SAP B1. */
export const MAX_LOTE = 36

/** ¿Hay que pedirle el lote al operario para finalizar esta tarea? */
export function requiereLote(t: Pick<Tarea, 'tipo' | 'sectorId' | 'esPrototipo'>, orden: OrdenProduccion | undefined, articulo: ArticuloSap | undefined): boolean {
  if (esReparacion(t as Tarea) || t.esPrototipo) return false
  if (!esOfSap(orden) || !articulo?.manejaLote || articulo.id !== orden.itemCode) return false
  return esEtapaQueFabrica(t, orden)
}

/** ¿Es la etapa que fabrica la pieza? (Pintar una cuba es otra tarea de la misma OF.) */
export function esEtapaQueFabrica(t: Pick<Tarea, 'sectorId'>, orden: OrdenProduccion): boolean {
  const sugerido = orden.itemCode ? sectorSugeridoSap(orden.itemCode, orden.linea) : undefined
  return !sugerido || areaDemora(sugerido) === areaDemora(t.sectorId)
}

export type ResultadoLote = { ok: true; lote: string } | { ok: false; error: string }

/** Limpia y valida lo que escribió el operario. */
export function validarLote(texto: string): ResultadoLote {
  // Espacios de más (de los bordes y repetidos en el medio) se van: el
  // operario tipea en una tablet y SAP compara el lote carácter por carácter.
  const lote = texto.trim().replace(/\s+/g, ' ')
  if (!lote) return { ok: false, error: 'Ingresá el número de lote de la pieza.' }
  if (lote.length > MAX_LOTE) return { ok: false, error: `El lote no puede superar los ${MAX_LOTE} caracteres.` }
  return { ok: true, lote }
}
