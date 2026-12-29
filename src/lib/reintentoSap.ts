import { supabase } from './supabaseClient'

// ============================================================
// v3.04 — Volver a mandar a SAP sin tocar el lote (el problema era el stock y ya
// se ajustó en SAP). El movimiento es el mismo: el worker verifica antes que no
// haya entrado, así que tocar dos veces no duplica la emisión.
// ============================================================

/** Devuelve el mensaje de error, o undefined si volvieron a la cola. */
export async function reintentarMovimientos(ids: string[]): Promise<string | undefined> {
  if (!supabase || !navigator.onLine) return 'Sin conexión. Probá de nuevo cuando vuelva el Wi-Fi.'
  const db = supabase
  const r = await Promise.all(ids.map((id) => db.rpc('sap_mov_reintentar', { p_id: id })))
  return r.find((x) => x.error)?.error?.message
}

/** Reintenta la emisión de UN material de una tarea (lotes_consumo.id). */
export async function reintentarEmision(lotesConsumoId: string): Promise<string | undefined> {
  if (!supabase || !navigator.onLine) return 'Sin conexión. Probá de nuevo cuando vuelva el Wi-Fi.'
  const { data, error } = await supabase.from('sap_movimientos').select('id')
    .eq('tipo', 'emision').eq('origen_tipo', 'lotes').eq('origen_id', lotesConsumoId).eq('estado', 'error')
  if (error) return error.message
  return reintentarMovimientos(((data ?? []) as { id: string }[]).map((x) => x.id))
}
