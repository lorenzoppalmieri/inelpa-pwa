import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { supabase } from '../../lib/supabaseClient'
import { traerTodoDe, type ConsultaPaginable } from '../../lib/supabaseFetch'
import { useAuth } from '../../auth/AuthContext'
import { esSuperAdmin } from '../../auth/roles'
import { fechaCorta, hhmm } from '../../lib/time'

// ============================================================
// v2.73 — ENVÍOS A SAP (Planificación)
//
// Lo que la PWA le manda a SAP: un recibo de producción por cada tarea de
// semielaborado finalizada y por cada transformador aprobado en laboratorio
// (docs/supabase_sap_movimientos_v2.73.sql). Los manda el worker
// (sap-worker/), que corre en una PC de INELPA con acceso a la red de SAP.
//
// Se lee EN LÍNEA, sin espejo en las tablets: es una pantalla de oficina.
// Lo que se ve: todo lo que no salió bien (sin importar la fecha) y lo de los
// últimos 30 días. Reintentar y Descartar van por funciones que controlan el
// rol en la base (planificación, logística o super admin).
// ============================================================

interface MovimientoSap {
  id: string
  origen_tipo: 'tarea' | 'laboratorio'
  origen_id: string
  orden_id: string | null
  doc_num: string | null
  item_code: string
  cantidad: number | string
  lote: string | null
  serie: string | null
  estado: 'pendiente' | 'enviando' | 'ok' | 'error' | 'bloqueado' | 'incierto' | 'descartado'
  intentos: number
  sap_doc_num: number | null
  emisiones: { itemCode: string; docNum?: number; lote?: string | null }[] | null
  error_codigo: string | null
  error_mensaje: string | null
  creado_en: string
  confirmado_en: string | null
}

const ESTADO: Record<MovimientoSap['estado'], { txt: string; clase: string }> = {
  pendiente: { txt: 'En cola', clase: 'prep-chip' },
  enviando: { txt: 'Enviando', clase: 'prep-chip hoy' },
  ok: { txt: '✓ En SAP', clase: 'prep-chip entregado' },
  error: { txt: 'Error', clase: 'prep-chip urgente' },
  bloqueado: { txt: 'Falta dato', clase: 'prep-chip urgente' },
  incierto: { txt: 'Verificar en SAP', clase: 'prep-chip urgente' },
  descartado: { txt: 'Descartado', clase: 'prep-chip' },
}
const CON_PROBLEMA = new Set(['error', 'bloqueado', 'incierto'])
type Filtro = 'problema' | 'cola' | 'ok' | 'todos'

export default function EnviosSap() {
  const { usuario } = useAuth()
  const puedeOperar = usuario?.rol === 'planificador' || usuario?.rol === 'logistica' || esSuperAdmin(usuario)
  const ordenes = useLiveQuery(() => db.ordenes.toArray(), []) ?? []
  const modeloDe = useMemo(() => new Map(ordenes.map((o) => [o.id, o.modelo])), [ordenes])

  const [movs, setMovs] = useState<MovimientoSap[] | null>(null)
  const [error, setError] = useState('')
  const [filtro, setFiltro] = useState<Filtro>('problema')
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [msg, setMsg] = useState('')

  const cargar = useCallback(async () => {
    if (!supabase) { setError('Sin conexión a Supabase configurada.'); return }
    const sb = supabase
    const desde = new Date(Date.now() - 30 * 86400000).toISOString()
    try {
      const filas = await traerTodoDe<MovimientoSap>('sap_movimientos', () =>
        sb.from('sap_movimientos')
          .select('id, origen_tipo, origen_id, orden_id, doc_num, item_code, cantidad, lote, serie, estado, intentos, sap_doc_num, emisiones, error_codigo, error_mensaje, creado_en, confirmado_en')
          .or(`estado.neq.ok,creado_en.gte.${desde}`)
          .order('creado_en', { ascending: false })
          .order('id') as unknown as ConsultaPaginable<MovimientoSap>)
      setMovs(filas)
      setError('')
    } catch (e) {
      setError(`No se pudo leer la cola: ${e instanceof Error ? e.message : String(e)}`)
    }
  }, [])

  // Al abrir y cada 30 segundos mientras la pantalla está abierta.
  useEffect(() => {
    void cargar()
    const id = setInterval(() => void cargar(), 30000)
    return () => clearInterval(id)
  }, [cargar])

  const lista = useMemo(() => (movs ?? []).filter((m) =>
    filtro === 'todos' ? true
      : filtro === 'problema' ? CON_PROBLEMA.has(m.estado)
        : filtro === 'cola' ? m.estado === 'pendiente' || m.estado === 'enviando'
          : m.estado === 'ok'), [movs, filtro])
  const n = (f: (m: MovimientoSap) => boolean) => (movs ?? []).filter(f).length

  async function reintentar(m: MovimientoSap) {
    if (!supabase) return
    setOcupado(m.id); setMsg('')
    const { data, error: e } = await supabase.rpc('sap_mov_reintentar', { p_id: m.id })
    setOcupado(null)
    if (e) { setMsg(`No se pudo: ${e.message}`); return }
    setMsg((data as { ok?: boolean })?.ok ? 'Vuelve a la cola: el worker lo manda en el próximo ciclo.' : 'Ese envío ya no estaba para reintentar.')
    void cargar()
  }

  async function descartar(m: MovimientoSap) {
    if (!supabase) return
    const motivo = window.prompt('¿Por qué se descarta? (ej. "Recibo hecho a mano en SAP")')
    if (!motivo?.trim()) return
    setOcupado(m.id); setMsg('')
    const { error: e } = await supabase.rpc('sap_mov_descartar', { p_id: m.id, p_motivo: motivo.trim() })
    setOcupado(null)
    if (e) { setMsg(`No se pudo: ${e.message}`); return }
    setMsg('Descartado.')
    void cargar()
  }

  return (
    <div>
      <div className="logi-kpis">
        <div className={'logi-kpi' + (n((m) => CON_PROBLEMA.has(m.estado)) > 0 ? ' prio-alta' : '')}>
          <div className="n">{n((m) => CON_PROBLEMA.has(m.estado))}</div><div className="l">Con problema</div>
        </div>
        <div className="logi-kpi prio-media"><div className="n">{n((m) => m.estado === 'pendiente' || m.estado === 'enviando')}</div><div className="l">En cola</div></div>
        <div className="logi-kpi prio-baja"><div className="n">{n((m) => m.estado === 'ok')}</div><div className="l">En SAP (30 días)</div></div>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <select className="input" value={filtro} onChange={(e) => setFiltro(e.target.value as Filtro)} style={{ maxWidth: 240 }}>
          <option value="problema">Con problema</option>
          <option value="cola">En cola / enviando</option>
          <option value="ok">Hechos en SAP</option>
          <option value="todos">Todos</option>
        </select>
        <button className="btn" onClick={() => void cargar()}>↻ Actualizar</button>
      </div>
      <div className="meta" style={{ marginBottom: 10 }}>
        Un recibo por cada tarea de semielaborado finalizada (OK en calidad) y por cada transformador aprobado en laboratorio. Los manda a SAP el worker instalado en la PC de INELPA.
      </div>
      {error && <div className="error-msg" style={{ textAlign: 'left', marginBottom: 10 }}>{error}</div>}
      {msg && <div className="meta" style={{ marginBottom: 10, color: 'var(--estado-fin)' }}>{msg}</div>}
      {movs === null && !error && <div className="empty">Cargando…</div>}
      {movs !== null && lista.length === 0 && <div className="empty">Nada para mostrar con este filtro.</div>}

      {lista.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="tabla-detalle">
            <thead>
              <tr><th>Fecha</th><th>Origen</th><th>OF</th><th>Artículo</th><th className="num">Cant.</th><th>Lote / serie</th><th>Estado</th><th>SAP</th><th>Detalle</th><th></th></tr>
            </thead>
            <tbody>
              {lista.map((m) => {
                const e = ESTADO[m.estado]
                return (
                  <tr key={m.id}>
                    <td>{fechaCorta(m.creado_en)} {hhmm(m.creado_en)}</td>
                    <td>{m.origen_tipo === 'laboratorio' ? 'Laboratorio' : 'Tarea'}</td>
                    <td>{m.doc_num ?? '—'}</td>
                    <td style={{ whiteSpace: 'normal' }}>
                      {(m.orden_id && modeloDe.get(m.orden_id)) || m.item_code}
                      <div className="meta">{m.item_code}</div>
                    </td>
                    <td className="num">{Number(m.cantidad)}</td>
                    <td>{m.serie ? `Serie ${m.serie}` : (m.lote ?? '—')}</td>
                    <td><span className={e.clase}>{e.txt}</span>{m.intentos > 1 && <div className="meta">{m.intentos} intentos</div>}</td>
                    <td>
                      {m.sap_doc_num ? <>Recibo <strong>{m.sap_doc_num}</strong></> : '—'}
                      {(m.emisiones?.length ?? 0) > 0 && <div className="meta">{m.emisiones!.length} emisión(es)</div>}
                    </td>
                    <td style={{ whiteSpace: 'normal', minWidth: 220 }}>
                      {m.error_mensaje ?? (m.confirmado_en ? `Confirmado ${fechaCorta(m.confirmado_en)} ${hhmm(m.confirmado_en)}` : '')}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {puedeOperar && CON_PROBLEMA.has(m.estado) && (
                        <button className="btn" disabled={ocupado === m.id} onClick={() => void reintentar(m)} title="Volver a mandarlo a SAP">↻ Reintentar</button>
                      )}
                      {puedeOperar && (CON_PROBLEMA.has(m.estado) || m.estado === 'pendiente') && (
                        <button className="btn" disabled={ocupado === m.id} onClick={() => void descartar(m)} title="Ya se resolvió a mano en SAP, o no corresponde" style={{ marginLeft: 6 }}>✕</button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
