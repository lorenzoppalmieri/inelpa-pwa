import { useCallback, useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import type { Tarea } from '../types'
import { supabase } from '../lib/supabaseClient'
import LotesTarea from './LotesTarea'

// ============================================================
// v2.95 — Lo que hay que resolver: emisiones que SAP rechazó y recibos que esperan
// una emisión (v2.93: los que no tenían el lote de un componente). Se ve en
// Logística, que es quien los carga. Al guardar el lote, la base los devuelve sola a la
// cola (triggers de la v2.95). Se lee en línea; sin nada, no se dibuja.
// ============================================================
interface Fila { id: string; tipo: string; origen_tipo: string; origen_id: string; doc_num: string | null; item_code: string; error_mensaje: string | null }

export default function RecibosSinLote() {
  const [filas, setFilas] = useState<Fila[]>([])
  const cargar = useCallback(async () => {
    if (!supabase) return
    const { data } = await supabase.from('sap_movimientos')
      .select('id, tipo, origen_tipo, origen_id, doc_num, item_code, error_mensaje')
      .in('estado', ['error', 'incierto']).or('tipo.eq.emision,error_codigo.eq.FALTA_LOTE_COMP').order('creado_en').limit(100)
    if (data) setFilas(data as Fila[])
  }, [])
  useEffect(() => {
    void cargar()
    const id = setInterval(() => void cargar(), 30000)
    return () => clearInterval(id)
  }, [cargar])

  const tareas = useLiveQuery(async () => {
    const m = new Map<string, Tarea>()
    for (const f of filas) {
      const tareaId = f.origen_tipo === 'lotes' ? (await db.lotesConsumo.get(f.origen_id))?.tareaId : f.origen_tipo === 'laboratorio' ? (await db.laboratorio.get(f.origen_id))?.tareaOrigenId : f.origen_id
      const t = tareaId ? await db.tareas.get(tareaId) : undefined
      if (t) m.set(f.id, t)
    }
    return m
  }, [filas])

  async function reintentar(id: string) {
    if (!supabase) return
    const { error } = await supabase.rpc('sap_mov_reintentar', { p_id: id })
    if (error) window.alert(`No se pudo: ${error.message}`)
    void cargar()
  }

  if (filas.length === 0) return null
  return (
    <details className="materiales-tarea" open style={{ marginBottom: 14 }}>
      <summary>⚠ Para resolver en SAP ({filas.length})</summary>
      <div className="meta" style={{ margin: '6px 0' }}>Al corregir el lote se manda solo. Si el problema era stock, cargalo en SAP y tocá Reintentar.</div>
      {filas.map((f) => {
        const t = tareas?.get(f.id)
        return (
          <details key={f.id} className="card">
            <summary><strong>{f.tipo === 'emision' ? 'Emisión' : 'Recibo en espera'} · OF {f.doc_num ?? '—'}</strong> · {f.item_code}</summary>
            <div className="meta" style={{ margin: '6px 0' }}>{f.error_mensaje}</div>
            {t && <LotesTarea tarea={t} />}
            {f.tipo === 'emision' && <button type="button" className="btn" onClick={() => void reintentar(f.id)}>↻ Reintentar</button>}
          </details>
        )
      })}
    </details>
  )
}
