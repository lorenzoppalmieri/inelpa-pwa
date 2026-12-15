import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import type { TareaLaboratorio } from '../../types'
import { idDespachoDeLab } from '../../types'
import { esSuperAdmin } from '../../auth/roles'
import { useAuth } from '../../auth/AuthContext'
import { guardarLaboratorio } from '../../sync/syncEngine'
import { fechaCorta, hhmm, fmtDur } from '../../lib/time'
import { calcularTiempoProductivo, JORNADA_PRODUCTIVA_MIN } from '../../lib/calendario'
import { PERIODOS_HISTORIAL, rangoReporte, enRango, type PeriodoReporte } from '../../lib/periodoReporte'
import { aprobarEnLaboratorio, rechazarEnLaboratorio, completarSerieLab } from '../../lib/resultadoLab'

// ============================================================
// LABORATORIO (v2.79) — APROBADO O RECHAZADO.
//
// Los trafos llegan solos cuando Montaje PO finaliza (y desde v2.79 no pueden
// llegar sin N° de serie). El laboratorista hace una sola cosa: marcar si el
// transformador APROBÓ o se RECHAZA. Aprobado lo libera a Despacho; rechazado
// pide el motivo y se lo manda al planificador (Retrabajos) y a SGO.
//
// Se sacó la ficha con checklist de 8 ensayos, el cálculo de pérdidas, el
// protocolo PDF obligatorio y el Registro General: no se pudieron usar en
// planta. Lo que ya estaba cargado sigue guardado en la base.
// La lógica de aprobar/rechazar vive en lib/resultadoLab.ts.
// ============================================================

const PAGINA = 20
const JORNADA_MIN = JORNADA_PRODUCTIVA_MIN

/** Semáforo de espera en la cola (horas de planta, no de reloj). */
function colorEspera(min: number): string {
  if (min > 3 * JORNADA_MIN) return 'var(--rojo)'
  if (min > JORNADA_MIN) return 'var(--naranja)'
  return 'var(--estado-fin)'
}

const serie = (t: TareaLaboratorio) => t.nroSerie?.trim() || ''

export default function LaboratorioView() {
  const { usuario } = useAuth()
  const puedeAnular = esSuperAdmin(usuario)
  const tareas = useLiveQuery(() => db.laboratorio.toArray(), []) ?? []

  const [periodo, setPeriodo] = useState<PeriodoReporte>('mes_actual')
  const [buscar, setBuscar] = useState('')
  const [tope, setTope] = useState(PAGINA)
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState<string | null>(null)
  // Rechazo en curso: id de la ficha + motivo tipeado.
  const [rechazando, setRechazando] = useState<{ id: string; motivo: string } | null>(null)
  // Serie que se está completando en una ficha vieja que llegó sin serie.
  const [series, setSeries] = useState<Record<string, string>>({})
  // Anulación (solo super admin).
  const [anulando, setAnulando] = useState<TareaLaboratorio | null>(null)
  const [motivoAnular, setMotivoAnular] = useState('')
  const [errAnular, setErrAnular] = useState('')
  const [verAnuladas, setVerAnuladas] = useState(false)

  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setAhora(Date.now()), 30000); return () => clearInterval(id) }, [])
  const ahoraISO = new Date(ahora).toISOString()
  useEffect(() => { setTope(PAGINA) }, [periodo, buscar])

  const coincide = (t: TareaLaboratorio, q: string) =>
    !q || `${t.modelo} ${t.nroSerie ?? ''} ${t.ot ?? ''} ${t.cliente ?? ''} ${t.comentario ?? ''}`.toLowerCase().includes(q)

  const g = useMemo(() => {
    const q = buscar.trim().toLowerCase()
    const pendientes = tareas.filter((t) => t.estado !== 'finalizada' && t.estado !== 'anulada' && coincide(t, q))
      .sort((a, b) => (a.creada < b.creada ? -1 : 1))
    const anuladas = tareas.filter((t) => t.estado === 'anulada' && coincide(t, q))
      .sort((a, b) => ((b.anuladaEn ?? '') < (a.anuladaEn ?? '') ? -1 : 1))
    const r = rangoReporte(periodo)
    const finalizadas = tareas
      .filter((t) => t.estado === 'finalizada' && enRango(t.finalizada ?? t.creada, r.desde, r.hasta) && coincide(t, q))
      .sort((a, b) => ((b.finalizada ?? '') < (a.finalizada ?? '') ? -1 : 1))
    const aprobadas = finalizadas.filter((t) => t.resultado !== 'retrabajo').length
    return { pendientes, anuladas, finalizadas, aprobadas, rechazadas: finalizadas.length - aprobadas }
  }, [tareas, periodo, buscar])

  const visibles = g.finalizadas.slice(0, tope)
  const nombrePeriodo = PERIODOS_HISTORIAL.find((p) => p.id === periodo)?.label ?? ''

  // ---------- Acciones ----------
  async function aprobar(t: TareaLaboratorio) {
    if (!window.confirm(`¿APROBADO?\n\n${t.modelo}\nSerie ${serie(t)}\nCliente ${t.cliente || 'Stock'}\n\nSe libera a Despacho.`)) return
    setOcupado(t.id); setMsg('')
    const r = await aprobarEnLaboratorio(t, usuario?.usuario)
    setOcupado(null)
    if (!r.ok) { setMsg(r.error); return }
    if (r.aviso) window.alert(r.aviso)
    setMsg(`✓ Aprobado: ${t.modelo} · Serie ${serie(t)} → Despacho.`)
  }

  async function confirmarRechazo(t: TareaLaboratorio) {
    if (!rechazando || rechazando.id !== t.id) return
    setOcupado(t.id); setMsg('')
    const r = await rechazarEnLaboratorio(t, rechazando.motivo, usuario?.usuario)
    setOcupado(null)
    if (!r.ok) { setMsg(r.error); return }
    setRechazando(null)
    setMsg(`✗ Rechazado: ${t.modelo} · Serie ${serie(t)} → Retrabajo.`)
  }

  async function guardarSerie(t: TareaLaboratorio) {
    const r = await completarSerieLab(t, series[t.id] ?? '')
    if (!r.ok) { setMsg(r.error); return }
    setSeries((s) => { const n = { ...s }; delete n[t.id]; return n })
  }

  async function pedirAnular(t: TareaLaboratorio) {
    setMotivoAnular(''); setErrAnular('')
    const desp = await db.despachos.get(idDespachoDeLab(t.id))
    if (desp) setErrAnular('Esta ficha ya liberó el trafo a Despacho. Primero hay que dar de baja el despacho.')
    setAnulando(t)
  }
  async function confirmarAnular() {
    const t = anulando
    if (!t || !motivoAnular.trim() || errAnular) return
    await guardarLaboratorio({ ...t, estado: 'anulada', anuladaEn: new Date().toISOString(), anuladaPor: usuario?.usuario, motivoAnulacion: motivoAnular.trim() })
    setAnulando(null); setMotivoAnular('')
  }
  async function restaurar(t: TareaLaboratorio) {
    if (!window.confirm(`Devolver a la cola:\n\n${t.modelo}\nSerie ${serie(t) || '(sin serie)'}`)) return
    await guardarLaboratorio({ ...t, estado: 'pendiente', anuladaEn: undefined, anuladaPor: undefined, motivoAnulacion: undefined })
  }

  const grande = { flex: 1, minHeight: 56, fontSize: '1.1rem', fontWeight: 900 } as const

  return (
    <div>
      <div className="section-title" style={{ margin: '4px 0 12px' }}>🔬 Laboratorio</div>

      <div className="logi-kpis">
        <div className="logi-kpi"><div className="n">{g.pendientes.length}</div><div className="l">Por ensayar</div></div>
        <div className="logi-kpi"><div className="n" style={{ color: 'var(--estado-fin)' }}>{g.aprobadas}</div><div className="l">Aprobados · {nombrePeriodo}</div></div>
        <div className="logi-kpi"><div className="n" style={{ color: 'var(--rojo)' }}>{g.rechazadas}</div><div className="l">Rechazados · {nombrePeriodo}</div></div>
      </div>

      <div className="filtros">
        <input className="input" value={buscar} onChange={(e) => setBuscar(e.target.value)}
          placeholder="🔍 Buscar por modelo, N° de serie, OT o cliente…" style={{ flex: 1, minWidth: 220 }} />
        <select className="select" value={periodo} onChange={(e) => setPeriodo(e.target.value as PeriodoReporte)}>
          {PERIODOS_HISTORIAL.map((p) => <option key={p.id} value={p.id}>Historial · {p.label}</option>)}
        </select>
      </div>

      {msg && <div className="card" style={{ borderLeft: '4px solid var(--azul-claro)', marginBottom: 10 }}><div className="meta" style={{ fontWeight: 700 }}>{msg}</div></div>}

      {/* ---------- POR ENSAYAR ---------- */}
      <div className="section-title">Por ensayar ({g.pendientes.length})</div>
      {g.pendientes.length === 0
        ? <div className="empty">{buscar ? 'Ningún transformador coincide con la búsqueda.' : 'No hay transformadores esperando ensayo.'}</div>
        : g.pendientes.map((t) => {
          const min = calcularTiempoProductivo(t.creada, ahoraISO)
          const sinSerie = !serie(t)
          const enRechazo = rechazando?.id === t.id
          const trabajando = ocupado === t.id
          return (
            <div className="card" key={t.id} style={{ borderLeft: `5px solid ${sinSerie ? 'var(--naranja)' : colorEspera(min)}` }}>
              <div style={{ fontSize: '1.15rem', fontWeight: 800 }}>
                {t.modelo}
                {sinSerie
                  ? <span style={{ color: 'var(--naranja)' }}> · ⚠ falta N° de serie</span>
                  : <> · Serie <span style={{ fontSize: '1.3rem' }}>{serie(t)}</span></>}
              </div>
              <div className="meta" style={{ marginTop: 2 }}>
                Cliente <strong>{t.cliente || 'Stock'}</strong>{t.ot ? ` · OT ${t.ot}` : ''}
                {t.linea ? ` · ${t.linea === 'rural' ? 'Rural' : 'Distribución'}` : ''}
                {' · '}llegó {fechaCorta(t.creada)} {hhmm(t.creada)}
                {' · '}<strong style={{ color: colorEspera(min) }}>esperando {fmtDur(min)}</strong>
              </div>

              {/* Fichas de antes del cambio que llegaron sin serie: se completa acá. */}
              {sinSerie && (
                <div className="row-actions" style={{ marginTop: 10 }}>
                  <input className="input" style={{ flex: 1, minWidth: 160 }} placeholder="N° de serie del transformador"
                    value={series[t.id] ?? ''} onChange={(e) => setSeries((s) => ({ ...s, [t.id]: e.target.value }))} />
                  <button className="btn btn-primary" disabled={!(series[t.id] ?? '').trim()} onClick={() => void guardarSerie(t)}>Guardar serie</button>
                </div>
              )}

              {!sinSerie && !enRechazo && (
                <div className="row-actions" style={{ marginTop: 10 }}>
                  <button className="btn btn-verde" style={grande} disabled={trabajando} onClick={() => void aprobar(t)}>✓ APROBADO</button>
                  <button className="btn btn-rojo" style={grande} disabled={trabajando}
                    onClick={() => { setRechazando({ id: t.id, motivo: '' }); setMsg('') }}>✗ RECHAZADO</button>
                </div>
              )}

              {enRechazo && (
                <div style={{ marginTop: 10 }}>
                  <label className="meta" style={{ fontWeight: 700 }}>Motivo del rechazo <span style={{ color: 'var(--rojo)' }}>*</span></label>
                  <textarea className="input" rows={2} autoFocus value={rechazando?.motivo ?? ''}
                    onChange={(e) => setRechazando({ id: t.id, motivo: e.target.value })}
                    placeholder="ej. no pasa tensión aplicada en BT" style={{ width: '100%', resize: 'vertical' }} />
                  <div className="row-actions" style={{ marginTop: 8 }}>
                    <button className="btn" style={{ flex: 1 }} onClick={() => setRechazando(null)}>Cancelar</button>
                    <button className="btn btn-rojo" style={{ flex: 2, fontWeight: 800 }}
                      disabled={!(rechazando?.motivo ?? '').trim() || trabajando} onClick={() => void confirmarRechazo(t)}>
                      Confirmar rechazo
                    </button>
                  </div>
                </div>
              )}

              {puedeAnular && !enRechazo && (
                <div style={{ marginTop: 8, textAlign: 'right' }}>
                  <button className="btn" onClick={() => void pedirAnular(t)} title="Sacar de la cola (queda registrado)">✕ Anular ficha</button>
                </div>
              )}
            </div>
          )
        })}

      {/* ---------- HISTORIAL ---------- */}
      <div className="section-title">Historial · {nombrePeriodo} ({g.finalizadas.length})</div>
      {g.finalizadas.length === 0
        ? <div className="empty">Sin resultados en este período.</div>
        : <>
            {visibles.map((t) => {
              const rechazo = t.resultado === 'retrabajo'
              return (
                <div className="card" key={t.id} style={{ borderLeft: `4px solid ${rechazo ? 'var(--rojo)' : 'var(--estado-fin)'}` }}>
                  <div className="card-header">
                    <div>
                      <h3>{t.modelo}{serie(t) ? ` · Serie ${serie(t)}` : ''}</h3>
                      <div className="meta">
                        {t.finalizada ? `${fechaCorta(t.finalizada)} ${hhmm(t.finalizada)}` : ''}
                        {t.finalizadaPor ? ` · ${t.finalizadaPor}` : ''}
                        {t.cliente ? ` · ${t.cliente}` : ''}{t.ot ? ` · OT ${t.ot}` : ''}
                      </div>
                      {rechazo && t.comentario && <div className="meta" style={{ color: 'var(--rojo)' }}>Motivo: {t.comentario}</div>}
                    </div>
                    <span className="estado-chip" style={{ background: rechazo ? 'var(--rojo)' : 'var(--estado-fin)', color: rechazo ? '#fff' : '#05230f' }}>
                      {rechazo ? '✗ Rechazado' : '✓ Aprobado'}
                    </span>
                  </div>
                </div>
              )
            })}
            {g.finalizadas.length > visibles.length && (
              <button className="btn btn-bloque" onClick={() => setTope((n) => n + PAGINA)}>
                ▼ Ver {Math.min(PAGINA, g.finalizadas.length - visibles.length)} más
              </button>
            )}
          </>}

      {/* ---------- Fichas anuladas (solo super admin) ---------- */}
      {puedeAnular && g.anuladas.length > 0 && (
        <>
          <button className="btn btn-bloque" style={{ marginTop: 18 }} onClick={() => setVerAnuladas((v) => !v)}>
            {verAnuladas ? '▲ Ocultar' : '▼ Ver'} fichas anuladas ({g.anuladas.length})
          </button>
          {verAnuladas && g.anuladas.map((t) => (
            <div className="card" key={t.id} style={{ opacity: .75 }}>
              <h3 style={{ textDecoration: 'line-through' }}>{t.modelo}{serie(t) ? ` · Serie ${serie(t)}` : ' · (sin serie)'}</h3>
              <div className="meta">
                Anulada por <strong>{t.anuladaPor || '—'}</strong>{t.anuladaEn ? ` el ${fechaCorta(t.anuladaEn)} ${hhmm(t.anuladaEn)}` : ''}
                {t.motivoAnulacion ? ` · ${t.motivoAnulacion}` : ''}
              </div>
              <div className="row-actions" style={{ marginTop: 6 }}>
                <button className="btn" onClick={() => void restaurar(t)}>↺ Devolver a la cola</button>
              </div>
            </div>
          ))}
        </>
      )}

      {anulando && (
        <div className="modal-overlay" onClick={() => setAnulando(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Anular ficha de laboratorio</h2>
            <div className="meta"><strong>{anulando.modelo}</strong> · Serie {serie(anulando) || '(sin serie)'}{anulando.ot ? ` · OT ${anulando.ot}` : ''}</div>
            {errAnular
              ? <div className="meta" style={{ color: 'var(--rojo)', fontWeight: 700, marginTop: 10 }}>⚠ {errAnular}</div>
              : (
                <div className="field" style={{ marginTop: 12 }}>
                  <label>Motivo *</label>
                  <input className="input" autoFocus value={motivoAnular} onChange={(e) => setMotivoAnular(e.target.value)}
                    placeholder="ej. duplicada por error de carga" />
                </div>
              )}
            <div className="row-actions" style={{ marginTop: 12 }}>
              <button className="btn" style={{ flex: 1 }} onClick={() => setAnulando(null)}>Cancelar</button>
              <button className="btn btn-naranja" style={{ flex: 1 }} disabled={!motivoAnular.trim() || !!errAnular} onClick={() => void confirmarAnular()}>
                Anular ficha
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
