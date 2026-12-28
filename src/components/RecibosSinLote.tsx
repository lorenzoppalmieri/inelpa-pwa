import { useCallback, useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import type { Tarea } from '../types'
import { supabase } from '../lib/supabaseClient'
import LotesTarea from './LotesTarea'

// ============================================================
// v2.93 — Recibos que SAP espera porque falta el lote de un componente. Se ve en
// Logística y en Envíos a SAP. Al guardar el lote, la base los devuelve sola a la
// cola (trigger lotes_consumo_destrabar). Se lee en línea; sin nada, no se dibuja.
// ============================================================
interface Fila { id: string; origen_tipo: string; origen_id: string; doc_num: string | null; item_code: string; error_mensaje: string | null }

export default function RecibosSinLote() {
  const [filas, setFilas] = useState<Fila[]>([])
  const cargar = useCallback(async () => {
    if (!supabase) return
    const { data } = await supabase.from('sap_movimientos')
      .select('id, origen_tipo, origen_id, doc_num, item_code, error_mensaje')
      .eq('estado', 'error').eq('error_codigo', 'FALTA_LOTE_COMP').order('creado_en').limit(100)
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
      const tareaId = f.origen_tipo === 'laboratorio' ? (await db.laboratorio.get(f.origen_id))?.tareaOrigenId : f.origen_id
      const t = tareaId ? await db.tareas.get(tareaId) : undefined
      if (t) m.set(f.id, t)
    }
    return m
  }, [filas])

  if (filas.length === 0) return null
  return (
    <details className="materiales-tarea" open style={{ marginBottom: 14 }}>
      <summary>⚠ Recibos frenados por falta de lote ({filas.length})</summary>
      <div className="meta" style={{ margin: '6px 0' }}>Al guardar el lote se mandan solos a SAP en un minuto.</div>
      {filas.map((f) => {
        const t = tareas?.get(f.id)
        return (
          <details key={f.id} className="card">
            <summary><strong>OF {f.doc_num ?? '—'}</strong> · {f.item_code}</summary>
            <div className="meta" style={{ margin: '6px 0' }}>{f.error_mensaje}</div>
            {t && <LotesTarea tarea={t} quien="todos" />}
          </details>
        )
      })}
    </details>
  )
}
