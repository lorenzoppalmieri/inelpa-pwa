import { db } from '../db/dexie'
import { componentePorCodigo } from '../data/catalogo'
import { supabase } from '../lib/supabaseClient'
import type { Tarea } from '../types'

// ============================================================
// v3.05 — La planilla de Parte Activa se completa sola con los lotes de las
// bobinas AT y BT y del núcleo que Logística ya cargó al entregar. El operario
// los puede corregir. Lo que no se sabe con certeza queda vacío para escribirlo.
// ============================================================

export interface LoteComponente { itemCode: string; nombre?: string; lote: string }

/** Lotes -> casilleros de la planilla (CAMPOS_PA). La fase sale del nombre (F1/F2/F3); sin fase, F1. */
export function camposBobinas(filas: LoteComponente[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of filas) {
    const lote = f.lote.trim()
    const at = f.itemCode.startsWith('BOBALT')
    const bt = f.itemCode.startsWith('BOBBAJ')
    if (!lote || !(at || bt || f.itemCode.startsWith('NUC'))) continue
    const fase = f.nombre?.match(/\bF([123])\b/i)?.[1] ?? '1'
    const k = at ? `bobina_f${fase}` : bt ? `bobina_bt_f${fase}` : 'nucleo'
    // Varias unidades en la misma tarea: se ven todos los lotes.
    const ya = out[k]?.split(' / ') ?? []
    if (!ya.includes(lote)) out[k] = [...ya, lote].join(' / ')
  }
  return out
}

/** Con señal pregunta a la base (única que sabe la BT); sin señal, lo que hay en el equipo. */
export async function bobinasDeTarea(tarea: Tarea): Promise<Record<string, string>> {
  if (supabase && navigator.onLine) {
    try {
      const { data, error } = await supabase.rpc('bobinas_de_tarea', { p_tarea: tarea.id })
      if (!error && Array.isArray(data)) {
        return camposBobinas((data as { item_code: string; nombre: string | null; lote: string }[])
          .map((x) => ({ itemCode: x.item_code, nombre: x.nombre ?? componentePorCodigo(x.item_code)?.descripcion, lote: x.lote })))
      }
    } catch { /* sin red: sigue con lo local */ }
  }
  const orden = tarea.ordenId ? await db.ordenes.get(tarea.ordenId) : undefined
  const of = orden?.sapDocEntry ? await db.ofComponentes.get(String(orden.sapDocEntry)) : undefined
  const cargados = await db.lotesConsumo.where('tareaId').equals(tarea.id).toArray()
  return camposBobinas(cargados.flatMap((c) => c.lotes.map((l) => ({
    itemCode: c.itemCode, lote: l.lote,
    nombre: of?.lineas.find((x) => x.itemCode === c.itemCode)?.nombre ?? componentePorCodigo(c.itemCode)?.descripcion,
  }))))
}
