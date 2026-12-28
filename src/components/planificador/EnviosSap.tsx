import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { supabase } from '../../lib/supabaseClient'
import { traerTodoDe, type ConsultaPaginable } from '../../lib/supabaseFetch'
import { useAuth } from '../../auth/AuthContext'
import { esSuperAdmin } from '../../auth/roles'
import { fechaCorta, hhmm } from '../../lib/time'

// ============================================================
// v2.73 — ENVÍOS A SAP (Planificación) · v2.83: latido del worker y detalle de cada envío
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
  tipo: 'recibo' | 'emision'
  origen_tipo: 'tarea' | 'laboratorio' | 'lotes'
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
  // aMano (17/12/2026): componente manual con lote en SAP; lo emite INELPA a mano en SAP.
  emisiones: { itemCode: string; docNum?: number; lote?: string | null; aMano?: boolean }[] | null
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

// v2.83: cada llamada al Service Layer de un movimiento (docs/supabase_sap_intentos_v2.83.sql).
interface IntentoSap {
  id: number
  intento: number | null
  worker: string | null
  metodo: string
  ruta: string
  payload: unknown
  http_status: number | null
  respuesta: unknown
  ms: number | null
  creado_en: string
}
interface LatidoWorker { worker: string; ultimo_contacto: string }

/** El worker pide trabajo cada 30 s: más de 3 minutos sin contacto = no está corriendo. */
const WORKER_CAIDO_MS = 3 * 60 * 1000

function haceCuanto(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000))
  if (s < 90) return `hace ${s} s`
  const m = Math.round(s / 60)
  if (m < 90) return `hace ${m} min`
  const h = Math.round(m / 60)
  if (h < 48) return `hace ${h} h`
  return `el ${fechaCorta(iso)} ${hhmm(iso)}`
}

const json = (x: unknown) => (x == null ? '—' : JSON.stringify(x, null, 2))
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
  // v2.83: latido del worker y detalle de intentos por movimiento.
  const [latidos, setLatidos] = useState<LatidoWorker[] | null | 'sin-tabla'>(null)
  const [abierto, setAbierto] = useState<string | null>(null)
  const [intentos, setIntentos] = useState<Record<string, IntentoSap[] | string>>({})

  const cargar = useCallback(async () => {
    if (!supabase) { setError('Sin conexión a Supabase configurada.'); return }
    const sb = supabase
    const desde = new Date(Date.now() - 30 * 86400000).toISOString()
    try {
      const filas = await traerTodoDe<MovimientoSap>('sap_movimientos', () =>
        sb.from('sap_movimientos')
          .select('id, tipo, origen_tipo, origen_id, orden_id, doc_num, item_code, cantidad, lote, serie, estado, intentos, sap_doc_num, emisiones, error_codigo, error_mensaje, creado_en, confirmado_en')
          .or(`estado.neq.ok,creado_en.gte.${desde}`)
          .order('creado_en', { ascending: false })
          .order('id') as unknown as ConsultaPaginable<MovimientoSap>)
      setMovs(filas)
      setError('')
    } catch (e) {
      setError(`No se pudo leer la cola: ${e instanceof Error ? e.message : String(e)}`)
    }
    // Latido: si la tabla todavía no existe (falta el SQL v2.83) no se rompe nada.
    const { data: lat, error: eLat } = await sb.from('sap_worker_estado').select('worker, ultimo_contacto').order('ultimo_contacto', { ascending: false })
    setLatidos(eLat ? 'sin-tabla' : ((lat ?? []) as LatidoWorker[]))
  }, [])

  async function verIntentos(m: MovimientoSap) {
    if (abierto === m.id) { setAbierto(null); return }
    setAbierto(m.id)
    if (!supabase) return
    setIntentos((x) => ({ ...x, [m.id]: 'Cargando…' }))
    const { data, error: e } = await supabase.from('sap_mov_intentos')
      .select('id, intento, worker, metodo, ruta, payload, http_status, respuesta, ms, creado_en')
      .eq('movimiento_id', m.id).order('id', { ascending: true }).limit(200)
    setIntentos((x) => ({
      ...x,
      [m.id]: e ? `No se pudo leer el detalle (${e.message}). ¿Se corrió el SQL v2.83?`
        : (data ?? []).length === 0 ? (m.intentos === 0 ? 'Todavía no se intentó mandar: el worker no lo tomó.' : 'Sin detalle registrado (intentos anteriores a la v2.83).')
          : (data as IntentoSap[]),
    }))
  }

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

  // v2.83: ¿el worker está vivo? Sin worker, todo queda en cola y nada llega a SAP.
  const ultimo = Array.isArray(latidos) && latidos.length > 0 ? latidos[0] : null
  const workerCaido = Array.isArray(latidos) && (!ultimo || Date.now() - new Date(ultimo.ultimo_contacto).getTime() > WORKER_CAIDO_MS)
  const enCola = n((m) => m.estado === 'pendiente' || m.estado === 'enviando')

  return (
    <div>
      {workerCaido && (
        <div className="nota" style={{ background: '#fef2f2', borderLeft: '4px solid #dc2626', padding: '8px 12px', borderRadius: '0 6px 6px 0', marginBottom: 12, color: '#000' }}>
          <strong>⚠ El enviador a SAP (worker) no está conectado</strong>
          {ultimo ? ` · último contacto ${haceCuanto(ultimo.ultimo_contacto)} (${ultimo.worker})` : ' · nunca se conectó'}.
          {' '}Las tareas finalizadas se guardan en la cola{enCola > 0 ? ` (${enCola} esperando)` : ''}, pero no llegan a SAP hasta que el worker vuelva a correr en la PC de INELPA (ver sap-worker/README.md).
        </div>
      )}
      {Array.isArray(latidos) && !workerCaido && ultimo && (
        <div className="meta" style={{ marginBottom: 10, color: 'var(--estado-fin)' }}>
          ● Enviador a SAP conectado ({ultimo.worker}, {haceCuanto(ultimo.ultimo_contacto)}).
        </div>
      )}
      {latidos === 'sin-tabla' && (
        <div className="meta" style={{ marginBottom: 10 }}>Para ver si el enviador a SAP está conectado, falta correr el SQL v2.83.</div>
      )}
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
        Un recibo por cada tarea de semielaborado finalizada (OK en calidad) y por cada transformador aprobado en laboratorio. La PWA no le habla a SAP directo: los manda el worker instalado en la PC de INELPA. Con «▾ Envío» se ve lo que se mandó y lo que respondió SAP.
      </div>
      {error && <div className="error-msg" style={{ textAlign: 'left', marginBottom: 10 }}>{error}</div>}
      {msg && <div className="meta" style={{ marginBottom: 10, color: 'var(--estado-fin)' }}>{msg}</div>}
      {movs === null && !error && <div className="empty">Cargando…</div>}
      {movs !== null && lista.length === 0 && <div className="empty">Nada para mostrar con este filtro.</div>}

      {lista.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table className="tabla-detalle">
            <thead>
              <tr><th>Fecha</th><th>Movimiento</th><th>OF</th><th>Artículo</th><th className="num">Cant.</th><th>Lote / serie</th><th>Estado</th><th>SAP</th><th>Detalle</th><th></th></tr>
            </thead>
            <tbody>
              {lista.map((m) => {
                const e = ESTADO[m.estado]
                const det = intentos[m.id]
                return (
                  <Fragment key={m.id}>
                  <tr>
                    <td>{fechaCorta(m.creado_en)} {hhmm(m.creado_en)}</td>
                    <td>{m.tipo === 'emision' ? <><strong>Emisión</strong><div className="meta">Logística</div></> : <><strong>Recibo</strong><div className="meta">{m.origen_tipo === 'laboratorio' ? 'Laboratorio' : 'Producción'}</div></>}</td>
                    <td>{m.doc_num ?? '—'}</td>
                    <td style={{ whiteSpace: 'normal' }}>
                      {(m.orden_id && modeloDe.get(m.orden_id)) || m.item_code}
                      <div className="meta">{m.item_code}</div>
                    </td>
                    <td className="num">{Number(m.cantidad)}</td>
                    <td>{m.serie ? `Serie ${m.serie}` : (m.lote ?? '—')}</td>
                    <td><span className={e.clase}>{e.txt}</span>{m.intentos > 1 && <div className="meta">{m.intentos} intentos</div>}</td>
                    <td>
                      {m.sap_doc_num ? <>{m.tipo === 'emision' ? 'Emisión' : 'Recibo'} <strong>{m.sap_doc_num}</strong></> : '—'}
                      {(m.emisiones ?? []).filter((x) => !x.aMano).length > 0 && <div className="meta">{(m.emisiones ?? []).filter((x) => !x.aMano).length} emisión(es)</div>}
                      {(m.emisiones ?? []).some((x) => x.aMano) && (
                        <div className="meta" style={{ color: 'var(--estado-pausa, #d97706)' }} title="Llevan lote en SAP: la emisión de producción se hace a mano en SAP">
                          Emitir a mano en SAP: {(m.emisiones ?? []).filter((x) => x.aMano).map((x) => x.itemCode).join(', ')}
                        </div>
                      )}
                    </td>
                    <td style={{ whiteSpace: 'normal', minWidth: 220 }}>
                      {m.error_mensaje ?? (m.confirmado_en ? `Confirmado ${fechaCorta(m.confirmado_en)} ${hhmm(m.confirmado_en)}` : '')}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button className="btn" onClick={() => void verIntentos(m)} title="Ver lo que se mandó a SAP y lo que respondió" style={{ marginRight: 6 }}>
                        {abierto === m.id ? '▴' : '▾'} Envío
                      </button>
                      {puedeOperar && CON_PROBLEMA.has(m.estado) && (
                        <button className="btn" disabled={ocupado === m.id} onClick={() => void reintentar(m)} title="Volver a mandarlo a SAP">↻ Reintentar</button>
                      )}
                      {puedeOperar && (CON_PROBLEMA.has(m.estado) || m.estado === 'pendiente') && (
                        <button className="btn" disabled={ocupado === m.id} onClick={() => void descartar(m)} title="Ya se resolvió a mano en SAP, o no corresponde" style={{ marginLeft: 6 }}>✕</button>
                      )}
                    </td>
                  </tr>
                  {abierto === m.id && (
                    <tr>
                      <td colSpan={10} style={{ whiteSpace: 'normal', background: 'var(--superficie-2, rgba(0,0,0,.15))' }}>
                        {typeof det === 'string' || det === undefined ? <div className="meta">{det ?? 'Cargando…'}</div> : (
                          det.map((i) => (
                            <details key={i.id} style={{ marginBottom: 6 }} open={i.metodo === 'POST'}>
                              <summary>
                                <strong>{i.metodo} {i.ruta}</strong>
                                {' → '}
                                <span style={{ color: i.http_status && i.http_status < 300 ? 'var(--estado-fin)' : 'var(--estado-parada, #dc2626)' }}>
                                  HTTP {i.http_status ?? '—'}
                                </span>
                                <span className="meta"> · intento {i.intento ?? '?'} · {fechaCorta(i.creado_en)} {hhmm(i.creado_en)}{i.ms != null ? ` · ${i.ms} ms` : ''}{i.worker ? ` · ${i.worker}` : ''}</span>
                              </summary>
                              {i.payload != null && (<><div className="meta">Enviado a SAP:</div><pre style={{ whiteSpace: 'pre-wrap', fontSize: '.75rem', margin: '2px 0 6px' }}>{json(i.payload)}</pre></>)}
                              <div className="meta">Respuesta de SAP:</div>
                              <pre style={{ whiteSpace: 'pre-wrap', fontSize: '.75rem', margin: '2px 0', maxHeight: 260, overflow: 'auto' }}>{json(i.respuesta)}</pre>
                            </details>
                          ))
                        )}
                      </td>
                    </tr>
                  )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
