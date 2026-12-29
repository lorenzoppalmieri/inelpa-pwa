import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { nombreSemielaborado, type Tarea } from '../types'
import { descripcionSemiTarea } from '../data/catalogo'
import { reintentarMovimientos } from '../lib/reintentoSap'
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

  const [ocupado, setOcupado] = useState<string | null>(null)
  async function reintentar(clave: string, ids: string[]) {
    setOcupado(clave)
    const e = await reintentarMovimientos(ids)
    setOcupado(null)
    if (e) window.alert(`No se pudo reintentar: ${e}`)
    void cargar()
  }

  // v3.04: una tarjeta por OF/tarea. Antes salía una por material y cada una
  // repetía la lista entera de lotes, con el botón escondido al final.
  const grupos = useMemo(() => {
    const m = new Map<string, { clave: string; tarea?: Tarea; filas: Fila[] }>()
    for (const f of filas) {
      const tarea = tareas?.get(f.id)
      const clave = tarea?.id ?? f.id
      const g = m.get(clave) ?? { clave, tarea, filas: [] }
      g.filas.push(f)
      m.set(clave, g)
    }
    return [...m.values()]
  }, [filas, tareas])

  if (filas.length === 0) return null
  return (
    <details className="materiales-tarea" open style={{ marginBottom: 14 }}>
      <summary>⚠ Para resolver en SAP ({grupos.length})</summary>
      <div className="meta" style={{ margin: '6px 0' }}>Si el lote estaba mal, corregilo y se manda solo. Si faltaba stock, ajustalo en SAP y tocá Reintentar.</div>
      {grupos.map((g) => {
        const emisiones = g.filas.filter((f) => f.tipo === 'emision')
        const espera = g.filas.some((f) => f.tipo !== 'emision')
        return (
          <div key={g.clave} className="card" style={{ marginBottom: 10 }}>
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <strong>OF {g.filas[0].doc_num ?? '—'}</strong>
                {g.tarea && <> · {nombreSemielaborado(g.tarea, descripcionSemiTarea(g.tarea))}</>}
                <div className="meta">
                  {emisiones.length > 0 && <>{emisiones.length} material(es) sin emitir</>}
                  {emisiones.length > 0 && espera && ' · '}
                  {espera && 'el recibo está esperando'}
                </div>
              </div>
              {emisiones.length > 0 && (
                <button type="button" className="btn btn-primary" disabled={ocupado === g.clave} onClick={() => void reintentar(g.clave, emisiones.map((f) => f.id))}>
                  {ocupado === g.clave ? 'Mandando…' : `↻ Reintentar${emisiones.length > 1 ? ` los ${emisiones.length}` : ''}`}
                </button>
              )}
            </div>
            <details style={{ marginTop: 6 }}>
              <summary>Ver detalle y lotes</summary>
              {g.filas.map((f) => <div key={f.id} className="meta" style={{ margin: '6px 0' }}>• {f.error_mensaje}</div>)}
              {g.tarea && <LotesTarea tarea={g.tarea} />}
            </details>
          </div>
        )
      })}
    </details>
  )
}
