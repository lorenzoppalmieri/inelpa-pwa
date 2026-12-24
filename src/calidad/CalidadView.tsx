import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { useAuth } from '../auth/AuthContext'
import { esSuperAdmin } from '../auth/roles'
import { guardarControlCalidad } from '../sync/syncEngine'
import { SECTORES, sectorById, type SectorId, type Tarea, type TareaLaboratorio } from '../types'
import { componentePorCodigo } from '../data/catalogo'
import { fechaCorta, hhmm } from '../lib/time'
import { PERIODOS_HISTORIAL, rangoReporte, enRango, type PeriodoReporte } from '../lib/periodoReporte'
import ChecklistCalidad, { type ResultadoChecklist } from './ChecklistCalidad'
import { constructivoDe, FORMULARIOS_CALIDAD, formularioPorId, itemsDe, type FormularioId } from './formularios'
import {
  ETAPA_FINAL_LABEL, formularioFinal, idControlFinal, idControlTarea, porValidar,
  aplicarDecisiones, enRetrabajo, FORM_RETRABAJO, type ControlCalidad, type DecisionNo,
} from './controles'
import ModalRetrabajo from './ModalRetrabajo'
import RetrabajosEncargado, { abiertos, useRetrabajosEncargado } from './RetrabajosEncargado'
import { motivoDesdeNoItems, SECTORES_CON_RETRABAJO } from './retrabajo'
import { ModalControlBobina, VistaRenglones } from './TarjetaBobina'
import { esTarjetaBobina, estadoBobina, pideTarjeta, tarjetasDeTarea, ESTADO_BOBINA_LABEL } from './bobinas'
import { cantidadTarea } from './bobinasEsperadas'

// ============================================================
// v2.80 — CALIDAD (encargados y planificación).
//
//  · v2.85: un No del colaborador ya no abre SGO solo. Al validar, el encargado
//    decide punto por punto si va a retrabajo o queda solo como observación.
//    Las planillas de Montaje entran en "Por validar" solo si tienen algún No.
//  · Por revisar (v2.91): solo las planillas con algún No. Las secciones las
//    controla el operario; el encargado resuelve los No y eso NO va a SGO.
//  · Retrabajos (v2.91): los que marcaron los operarios y los que detecta el
//    encargado. Registra causa y solución, y de ahí va completo a SGO.
//  · Control final: la hoja 2 de Montaje, por trafo. Columna del Encargado de
//    Montaje (la de Producto Terminado se hace desde la ficha de Despacho).
//  · Registro: todas las planillas completadas, con búsqueda y detalle.
//  · Piezas terminadas (v2.82): cualquier semielaborado terminado, propio o
//    recibido de otra área, para mandarlo a retrabajo si viene con problemas.
//  · "Retrabajo" (v2.82): además de firmar, el encargado puede mandar la pieza
//    a corregir. Crea una tarea de reparación para quien la fabricó
//    (ver calidad/retrabajo.ts).
//
// Un encargado ve lo de SUS sectores; planificación y super admin, todo.
// ============================================================

/** El control final arranca con esta versión de la app: los trafos de antes
 *  no aparecen como pendientes (no tendría sentido controlarlos ahora). */
export const INICIO_CONTROL_FINAL = '2026-12-15'

type Sub = 'validar' | 'retrabajos' | 'final' | 'registro' | 'piezas' | 'bobinas'
type PeriodoPiezas = '7d' | 'mes_actual' | 'mes_anterior'

const nNA = (c: ControlCalidad) => Object.values(c.respuestas).filter((x) => x.r === 'na').length

const chipResultado = (c: ControlCalidad) => (
  <span className="estado-chip" style={{ background: c.resultado === 'ok' ? 'var(--estado-fin)' : 'var(--rojo)', color: c.resultado === 'ok' ? '#05230f' : '#fff' }}>
    {c.resultado === 'ok' ? 'Todo OK' : `${c.itemsNo} en No`}{nNA(c) ? ` · ${nNA(c)} N/A` : ''}
  </span>
)

export function nombreFormulario(c: ControlCalidad): string {
  const f = formularioPorId(c.formulario)
  const base = f?.titulo ?? c.formulario
  return c.etapa ? `${base} · ${ETAPA_FINAL_LABEL[c.etapa]}` : base
}

/** Los puntos en No de un control, con su observación (los N/A no entran). */
export function listaNo(c: ControlCalidad) {
  const f = formularioPorId(c.formulario)
  if (!f) return []
  return itemsDe(f).filter((it) => c.respuestas[it.cod]?.r === 'no')
    .map((it) => ({ cod: it.cod, texto: it.texto, obs: c.respuestas[it.cod]?.obs ?? (it.medicion ? `medido ${c.datos[it.medicion.campo] ?? '—'} ${it.medicion.unidad}` : undefined), dec: c.respuestas[it.cod]?.dec, decObs: c.respuestas[it.cod]?.decObs }))
}

export default function CalidadView({ subInicial = 'validar' }: { subInicial?: 'validar' | 'retrabajos' }) {
  const { usuario } = useAuth()
  const todos = esSuperAdmin(usuario) || usuario?.rol === 'planificador'
  const misSectores = new Set<SectorId>(usuario?.sectores ?? [])
  const controles = useLiveQuery(() => db.controlesCalidad.toArray(), []) ?? []
  const fichasLab = useLiveQuery(() => db.laboratorio.toArray(), []) ?? []

  const [sub, setSub] = useState<Sub>(subInicial)
  const nRetrabajos = abiertos(useRetrabajosEncargado()).length
  const [viendo, setViendo] = useState<ControlCalidad | null>(null)
  const [validando, setValidando] = useState<{ id: string; obs: string; dec: Record<string, { dec?: DecisionNo; decObs?: string }> } | null>(null)
  const [haciendoFinal, setHaciendoFinal] = useState<TareaLaboratorio | null>(null)
  const [periodo, setPeriodo] = useState<PeriodoReporte>('mes_actual')
  const [buscar, setBuscar] = useState('')
  const [filtroForm, setFiltroForm] = useState<'todos' | FormularioId>('todos')
  const [msg, setMsg] = useState('')
  // v2.82: retrabajo en curso (pieza de origen + planilla si la hay).
  const [retrabajo, setRetrabajo] = useState<{ origen: Tarea; control?: ControlCalidad; motivo: string } | null>(null)
  const [sectorPiezas, setSectorPiezas] = useState<'mios' | SectorId>('mios')
  const [periodoPiezas, setPeriodoPiezas] = useState<PeriodoPiezas>('7d')
  const [buscarPiezas, setBuscarPiezas] = useState('')
  const tareas = useLiveQuery(() => db.tareas.toArray(), []) ?? []
  const usuarios = useLiveQuery(() => db.usuarios.toArray(), []) ?? []
  const eventosSgo = useLiveQuery(() => db.eventosSGO.toArray(), []) ?? []

  // Líneas de montaje del encargado (para el control final).
  const lineasMontaje = useMemo(() => {
    const s = new Set<string>()
    for (const x of misSectores) {
      if (x === 'montaje_pa_dist' || x === 'montaje_po_dist') s.add('distribucion')
      if (x === 'montaje_pa_rural' || x === 'montaje_po_rural') s.add('rural')
    }
    return s
  }, [usuario?.sectores])

  // Lo del colaborador va por sector; el control final, por línea de montaje.
  const esMio = (c: ControlCalidad) => todos
    || (c.sectorId ? misSectores.has(c.sectorId) : (!!c.etapa && lineasMontaje.has(c.linea ?? 'distribucion')))

  const porId = useMemo(() => new Map(controles.map((c) => [c.id, c])), [controles])

  const pendientesValidar = useMemo(
    () => controles.filter((c) => porValidar(c) && esMio(c))
      .sort((a, b) => ((a.completadoEn ?? '') < (b.completadoEn ?? '') ? -1 : 1)),
    [controles, usuario],
  )

  const trafosFinal = useMemo(() => fichasLab
    .filter((t) => t.estado !== 'anulada' && t.creada.slice(0, 10) >= INICIO_CONTROL_FINAL)
    .filter((t) => todos || lineasMontaje.has(t.linea ?? 'distribucion'))
    .map((t) => ({ t, montaje: porId.get(idControlFinal('montaje', t.id)), pt: porId.get(idControlFinal('pt', t.id)) }))
    .sort((a, b) => (Number(!!a.montaje) - Number(!!b.montaje)) || (a.t.creada < b.t.creada ? 1 : -1)),
  [fichasLab, porId, lineasMontaje, todos])
  const nFinalPend = trafosFinal.filter((x) => !x.montaje).length

  const registro = useMemo(() => {
    const r = rangoReporte(periodo)
    const q = buscar.trim().toLowerCase()
    return controles
      .filter(esMio)
      .filter((c) => !esTarjetaBobina(c) && c.formulario !== FORM_RETRABAJO)
      .filter((c) => enRango(c.completadoEn ?? c.actualizado, r.desde, r.hasta))
      .filter((c) => filtroForm === 'todos' || c.formulario === filtroForm)
      .filter((c) => !q || `${c.modelo ?? ''} ${c.nroSerie ?? ''} ${c.ot ?? ''} ${c.completadoPor ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => ((b.completadoEn ?? '') < (a.completadoEn ?? '') ? -1 : 1))
  }, [controles, periodo, buscar, filtroForm, usuario])

  // v2.82 — piezas terminadas (fabricación) para mandar a retrabajo.
  const nombreUsuario = useMemo(() => new Map(usuarios.map((u) => [u.id, u.nombre])), [usuarios])
  const tareaPorId = useMemo(() => new Map(tareas.map((t) => [t.id, t])), [tareas])
  const conExpediente = useMemo(() => new Set(eventosSgo.filter((e) => e.tareaId && e.retrabajo).map((e) => e.tareaId!)), [eventosSgo])
  const piezas = useMemo(() => {
    const hoy = new Date()
    const desde = periodoPiezas === '7d'
      ? new Date(hoy.getTime() - 7 * 86400000)
      : periodoPiezas === 'mes_actual' ? new Date(hoy.getFullYear(), hoy.getMonth(), 1) : new Date(hoy.getFullYear(), hoy.getMonth() - 1, 1)
    const hasta = periodoPiezas === 'mes_anterior' ? new Date(hoy.getFullYear(), hoy.getMonth(), 1) : new Date(hoy.getTime() + 86400000)
    const q = buscarPiezas.trim().toLowerCase()
    return tareas
      .filter((t) => t.estado === 'finalizada' && t.tipo !== 'reparacion' && !!t.finReal)
      .filter((t) => SECTORES_CON_RETRABAJO.includes(t.sectorId))
      .filter((t) => (sectorPiezas === 'mios' ? (todos || misSectores.has(t.sectorId)) : t.sectorId === sectorPiezas))
      .filter((t) => t.finReal! >= desde.toISOString() && t.finReal! < hasta.toISOString())
      .filter((t) => !q || `${t.modelo} ${t.nroTransformador ?? ''} ${t.componenteCodigo ?? ''} ${t.datosBobinado?.codigoBobina ?? ''} ${nombreUsuario.get(t.operarioId ?? '') ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => (a.finReal! < b.finReal! ? 1 : -1))
      .slice(0, 200)
  }, [tareas, sectorPiezas, periodoPiezas, buscarPiezas, usuario, nombreUsuario])

  // v2.84 — Identificación de bobina (Encargado de Bobinado).
  const [bobinaAbierta, setBobinaAbierta] = useState<ControlCalidad | null>(null)
  const bobinas = useMemo(() => controles.filter((c) => esTarjetaBobina(c) && esMio(c)), [controles, usuario])
  const bobPendControl = bobinas.filter((c) => estadoBobina(c) === 'pendiente_control')
    .sort((a, b) => ((a.datos.at_firma_en ?? '') < (b.datos.at_firma_en ?? '') ? -1 : 1))
  const bobPendAT = bobinas.filter((c) => estadoBobina(c) === 'pendiente_at')
  const bobAprobadas = bobinas.filter((c) => estadoBobina(c) === 'aprobada')
    .sort((a, b) => ((b.validadoEn ?? '') < (a.validadoEn ?? '') ? -1 : 1)).slice(0, 30)
  const tareasSinTarjeta = useMemo(() => tareas
    .filter((t) => pideTarjeta(t) && (todos || misSectores.has(t.sectorId)))
    .filter((t) => tarjetasDeTarea(controles, t).length < cantidadTarea(t))
    .sort((a, b) => ((a.finReal ?? '') < (b.finReal ?? '') ? 1 : -1)), [tareas, controles, usuario])

  /** Motivo sugerido: nunca los puntos que el encargado dejó en observación. */
  const motivoDe = (c: ControlCalidad) => motivoDesdeNoItems(listaNo(c).filter((n) => n.dec !== 'observacion'))
  const abrirValidacion = (c: ControlCalidad) => setValidando({ id: c.id, obs: '', dec: {} })
  function decidir(cod: string, d: { dec?: DecisionNo; decObs?: string }) {
    setValidando((v) => (v ? { ...v, dec: { ...v.dec, [cod]: { ...v.dec[cod], ...d } } } : v))
  }

  function pedirRetrabajoDeControl(c: ControlCalidad) {
    const origen = c.tareaId ? tareaPorId.get(c.tareaId) : undefined
    if (!origen) { setMsg('No encuentro la tarea de esta planilla en este equipo; buscala en "Piezas terminadas".'); return }
    setRetrabajo({ origen, control: c, motivo: motivoDe(c) })
  }

  async function validar(c: ControlCalidad) {
    if (!validando || validando.id !== c.id) return
    const nos = listaNo(c)
    if (nos.some((n) => !validando.dec[n.cod]?.dec)) return
    const ahora = new Date().toISOString()
    const firmado: ControlCalidad = {
      ...c, respuestas: aplicarDecisiones(c.respuestas, validando.dec),
      validadoPor: usuario?.usuario, validadoEn: ahora, obsEncargado: validando.obs.trim() || undefined, actualizado: ahora,
    }
    const aRetrabajo = nos.filter((n) => validando.dec[n.cod]?.dec === 'retrabajo')
    if (aRetrabajo.length) {
      // La firma se guarda junto con el retrabajo, al confirmarlo: si cancela
      // ese paso, la planilla sigue pendiente y no se creó nada.
      const origen = c.tareaId ? tareaPorId.get(c.tareaId) : undefined
      if (!origen) { setMsg('No encuentro la tarea de esta planilla en este equipo. Recargá la app y volvé a intentar.'); return }
      setRetrabajo({ origen, control: firmado, motivo: motivoDesdeNoItems(aRetrabajo) })
      return
    }
    await guardarControlCalidad(firmado)
    setValidando(null)
    setMsg(`Firmado: ${nombreFormulario(c)}${c.modelo ? ` · ${c.modelo}` : ''}.`)
  }

  async function guardarFinal(t: TareaLaboratorio, r: ResultadoChecklist) {
    const ahora = new Date().toISOString()
    const c: ControlCalidad = {
      id: idControlFinal('montaje', t.id), formulario: r.formulario.id, rit: r.formulario.rit, version: r.formulario.version,
      etapa: 'montaje', laboratorioId: t.id, tareaId: t.tareaOrigenId, linea: t.linea,
      modelo: t.modelo, nroSerie: t.nroSerie, ot: t.ot,
      respuestas: r.respuestas, datos: r.datos, resultado: r.resultado, itemsNo: r.noItems.length,
      completadoPor: usuario?.usuario, completadoEn: ahora, actualizado: ahora,
    }
    await guardarControlCalidad(c)
    setHaciendoFinal(null)
    setMsg(`Control final de montaje guardado: ${t.modelo}${t.nroSerie ? ` · Serie ${t.nroSerie}` : ''}.`)
  }

  const fechaHora = (iso?: string) => (iso ? `${fechaCorta(iso)} ${hhmm(iso)}` : '—')
  const pieza = (c: ControlCalidad) => (
    <>{c.modelo ?? '—'}{c.nroSerie ? ` · N° ${c.nroSerie}` : ''}{c.ot ? ` · OF ${c.ot}` : ''}{c.sectorId ? ` · ${sectorById(c.sectorId)?.nombre ?? c.sectorId}` : ''}</>
  )

  return (
    <div>
      <div className="section-title" style={{ margin: '4px 0 12px' }}>Controles de calidad</div>
      <div className="tabs" style={{ marginBottom: 12 }}>
        <button className={'tab' + (sub === 'validar' ? ' active' : '')} onClick={() => setSub('validar')}>Por revisar ({pendientesValidar.length})</button>
        <button className={'tab' + (sub === 'retrabajos' ? ' active' : '')} onClick={() => setSub('retrabajos')}>Retrabajos ({nRetrabajos})</button>
        <button className={'tab' + (sub === 'final' ? ' active' : '')} onClick={() => setSub('final')}>Control final ({nFinalPend})</button>
        <button className={'tab' + (sub === 'registro' ? ' active' : '')} onClick={() => setSub('registro')}>Registro</button>
        <button className={'tab' + (sub === 'piezas' ? ' active' : '')} onClick={() => setSub('piezas')}>Piezas terminadas</button>
        <button className={'tab' + (sub === 'bobinas' ? ' active' : '')} onClick={() => setSub('bobinas')}>Bobinas ({bobPendControl.length})</button>
      </div>
      {msg && <div className="card" style={{ borderLeft: '4px solid var(--azul-claro)' }}><div className="meta" style={{ fontWeight: 700 }}>{msg}</div></div>}

      {sub === 'retrabajos' && <RetrabajosEncargado />}

      {/* ---------- POR REVISAR ---------- */}
      {sub === 'validar' && (pendientesValidar.length === 0
        ? <div className="empty">No hay planillas con puntos en No para revisar.</div>
        : pendientesValidar.map((c) => {
          const nos = listaNo(c)
          const abierto = validando?.id === c.id
          return (
            <div className="card" key={c.id} style={{ borderLeft: `5px solid ${c.resultado === 'ok' ? 'var(--estado-fin)' : 'var(--rojo)'}` }}>
              <div className="card-header">
                <div>
                  <h3>{nombreFormulario(c)}</h3>
                  <div className="meta">{pieza(c)}</div>
                  <div className="meta">Completó <strong>{c.completadoPor ?? '—'}</strong> · {fechaHora(c.completadoEn)}</div>
                </div>
                {chipResultado(c)}
              </div>
              {nos.length > 0 && !abierto && (
                <div style={{ margin: '6px 0' }}>
                  {nos.map((n) => <div key={n.cod} className="meta" style={{ color: 'var(--rojo)' }}>✗ {n.cod}) {n.texto}{n.obs ? ` — ${n.obs}` : ''}</div>)}
                </div>
              )}
              {abierto ? (
                <div style={{ marginTop: 8 }}>
                  {nos.length > 0 && (
                    <div style={{ marginBottom: 10 }}>
                      <div className="meta" style={{ fontWeight: 800 }}>Puntos en No: elegí qué hacer con cada uno</div>
                      {nos.map((n) => {
                        const d = validando?.dec[n.cod]
                        return (
                          <div key={n.cod} style={{ padding: '8px 0', borderBottom: '1px solid var(--borde)' }}>
                            <div style={{ color: 'var(--rojo)', fontWeight: 700 }}>✗ {n.cod}) {n.texto}</div>
                            {n.obs && <div className="meta">Colaborador: {n.obs}</div>}
                            <div className="row-actions" style={{ marginTop: 6 }}>
                              <button type="button" className={'btn' + (d?.dec === 'retrabajo' ? ' btn-naranja' : '')} style={{ minHeight: 44, fontWeight: 800 }}
                                aria-pressed={d?.dec === 'retrabajo'} onClick={() => decidir(n.cod, { dec: 'retrabajo' })}>🔧 Mandar a retrabajo</button>
                              <button type="button" className={'btn' + (d?.dec === 'observacion' ? ' btn-primary' : '')} style={{ minHeight: 44, fontWeight: 800 }}
                                aria-pressed={d?.dec === 'observacion'} onClick={() => decidir(n.cod, { dec: 'observacion' })}>Solo observación</button>
                            </div>
                            {d?.dec === 'observacion' && (
                              <input className="input" style={{ width: '100%', marginTop: 6 }} value={d.decObs ?? ''}
                                placeholder="¿Por qué no va? ej. no aplica al modelo, se corrigió en el momento (opcional)"
                                onChange={(e) => decidir(n.cod, { decObs: e.target.value })} />
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                  <label className="meta">Observaciones del encargado (opcional)</label>
                  <textarea className="input" rows={2} value={validando?.obs ?? ''}
                    onChange={(e) => { const obs = e.target.value; setValidando((v) => (v ? { ...v, obs } : v)) }} style={{ width: '100%' }} />
                  <div className="row-actions" style={{ marginTop: 8 }}>
                    <button className="btn" style={{ flex: 1 }} onClick={() => setValidando(null)}>Cancelar</button>
                    {(() => {
                      const sinDecidir = nos.filter((n) => !validando?.dec[n.cod]?.dec).length
                      const van = nos.filter((n) => validando?.dec[n.cod]?.dec === 'retrabajo').length
                      return (
                        <button className={'btn ' + (van ? 'btn-naranja' : 'btn-verde')} style={{ flex: 2, fontWeight: 800 }} disabled={sinDecidir > 0} onClick={() => void validar(c)}>
                          {sinDecidir ? `Falta decidir ${sinDecidir}` : van ? `Firmar y mandar ${van} a retrabajo` : 'Firmar control'}
                        </button>
                      )
                    })()}
                  </div>
                </div>
              ) : (
                <div className="row-actions">
                  <button className="btn" onClick={() => setViendo(c)}>Ver planilla</button>
                  {/* Con puntos en No, el retrabajo se elige punto por punto al validar. */}
                  {nos.length === 0 && <button className="btn btn-naranja" style={{ fontWeight: 800 }} onClick={() => pedirRetrabajoDeControl(c)}>🔧 Retrabajo</button>}
                  <button className="btn btn-verde" style={{ flex: 1, fontWeight: 800 }} onClick={() => abrirValidacion(c)}>{nos.length ? `Revisar ${nos.length} en No y firmar` : '✓ Validar y firmar'}</button>
                </div>
              )}
            </div>
          )
        }))}

      {/* ---------- CONTROL FINAL ---------- */}
      {sub === 'final' && (
        <>
          <div className="meta" style={{ marginBottom: 10 }}>
            Trafos que terminaron Montaje PO desde el {fechaCorta(`${INICIO_CONTROL_FINAL}T12:00:00`)}. La columna de
            Producto Terminado se completa desde la ficha del despacho.
          </div>
          {trafosFinal.length === 0
            ? <div className="empty">No hay transformadores para el control final.</div>
            : trafosFinal.map(({ t, montaje, pt }) => (
              <div className="card" key={t.id} style={{ borderLeft: `5px solid ${montaje ? 'var(--estado-fin)' : 'var(--naranja)'}` }}>
                <div className="card-header">
                  <div>
                    <h3>{t.modelo}{t.nroSerie ? ` · Serie ${t.nroSerie}` : ' · (sin serie)'}</h3>
                    <div className="meta">
                      {t.cliente || 'Stock'}{t.ot ? ` · OF ${t.ot}` : ''} · {t.linea === 'rural' ? 'Rural' : 'Distribución'} · terminó {fechaHora(t.creada)}
                      {t.resultado ? ` · Laboratorio: ${t.resultado === 'aprobado' ? 'aprobado' : 'rechazado'}` : ''}
                    </div>
                    <div className="meta">
                      Montaje: {montaje ? <><strong>{montaje.completadoPor}</strong> {fechaHora(montaje.completadoEn)} {chipResultado(montaje)}</> : <strong style={{ color: 'var(--naranja)' }}>pendiente</strong>}
                      {' · '}Producto Terminado: {pt ? <><strong>{pt.completadoPor}</strong> {chipResultado(pt)}</> : 'pendiente'}
                    </div>
                  </div>
                </div>
                <div className="row-actions">
                  {montaje
                    ? <button className="btn" onClick={() => setViendo(montaje)}>Ver control de montaje</button>
                    : <button className="btn btn-primary" style={{ flex: 1, fontWeight: 800 }} onClick={() => setHaciendoFinal(t)}>Hacer control final</button>}
                  {pt && <button className="btn" onClick={() => setViendo(pt)}>Ver Producto Terminado</button>}
                </div>
              </div>
            ))}
        </>
      )}

      {/* ---------- REGISTRO ---------- */}
      {sub === 'registro' && (
        <>
          <div className="filtros">
            <input className="input" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar por modelo, N°, OF o quién lo completó…" style={{ flex: 1, minWidth: 220 }} />
            <select className="select" value={filtroForm} onChange={(e) => setFiltroForm(e.target.value as 'todos' | FormularioId)}>
              <option value="todos">Todas las planillas</option>
              {Object.values(FORMULARIOS_CALIDAD).map((f) => <option key={f.id} value={f.id}>{f.titulo}</option>)}
            </select>
            <select className="select" value={periodo} onChange={(e) => setPeriodo(e.target.value as PeriodoReporte)}>
              {PERIODOS_HISTORIAL.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>
          <div className="meta" style={{ marginBottom: 8 }}>{registro.length} control(es) · {registro.filter((c) => c.resultado === 'con_no').length} con algún No</div>
          {registro.length === 0
            ? <div className="empty">Sin controles en este período.</div>
            : registro.map((c) => (
              <div className="card" key={c.id}>
                <div className="card-header">
                  <div>
                    <h3>{nombreFormulario(c)}</h3>
                    <div className="meta">{pieza(c)}</div>
                    <div className="meta">
                      {c.completadoPor ?? '—'} · {fechaHora(c.completadoEn)}
                      {(c.validadoEn || porValidar(c)) && (c.validadoEn
                        ? <> · firmó <strong>{c.validadoPor}</strong> {fechaHora(c.validadoEn)}</>
                        : <strong style={{ color: 'var(--naranja)' }}> · falta que lo revise el encargado</strong>)}
                    </div>
                  </div>
                  {chipResultado(c)}
                </div>
                {listaNo(c).map((n) => (
                  <div key={n.cod} className="meta">
                    <span style={{ color: 'var(--rojo)' }}>✗ {n.cod}) {n.texto}{n.obs ? ` — ${n.obs}` : ''}</span>
                    {n.dec && <strong style={{ color: n.dec === 'retrabajo' ? 'var(--naranja)' : undefined }}> → {n.dec === 'retrabajo' ? 'a retrabajo' : 'solo observación'}{n.decObs ? ` (${n.decObs})` : ''}</strong>}
                  </div>
                ))}
                {enRetrabajo(c) && (
                  <div className="meta" style={{ color: 'var(--naranja)', fontWeight: 700 }}>
                    🔧 Enviada a retrabajo por {c.retrabajoPor} · {fechaHora(c.retrabajoEn)}{c.retrabajoMotivo ? ` · ${c.retrabajoMotivo}` : ''}
                  </div>
                )}
                <div className="row-actions">
                  <button className="btn" onClick={() => setViendo(c)}>Ver planilla</button>
                  {porValidar(c) && listaNo(c).length > 0 && (
                    <button className="btn btn-primary" style={{ fontWeight: 800 }} onClick={() => { setSub('validar'); abrirValidacion(c) }}>Revisar los No</button>
                  )}
                  {!enRetrabajo(c) && c.tareaId && !c.etapa && !(porValidar(c) && listaNo(c).length > 0) && (
                    <button className="btn btn-naranja" style={{ fontWeight: 800 }} onClick={() => pedirRetrabajoDeControl(c)}>🔧 Retrabajo</button>
                  )}
                </div>
              </div>
            ))}
        </>
      )}

      {/* ---------- PIEZAS TERMINADAS (v2.82) ---------- */}
      {sub === 'piezas' && (
        <>
          <div className="meta" style={{ marginBottom: 8 }}>
            Semielaborados terminados. Si una pieza tuya o una que recibiste de otra área viene con problemas,
            mandala a retrabajo: le llega a quien la fabricó. Cuando la corrige, cerrala en Retrabajos con la causa y va a SGO.
          </div>
          <div className="filtros">
            <input className="input" value={buscarPiezas} onChange={(e) => setBuscarPiezas(e.target.value)}
              placeholder="Buscar por modelo, N°, código de bobina o colaborador…" style={{ flex: 1, minWidth: 220 }} />
            <select className="select" value={sectorPiezas} onChange={(e) => setSectorPiezas(e.target.value as 'mios' | SectorId)}>
              <option value="mios">{todos ? 'Todos los sectores' : 'Mis sectores'}</option>
              {SECTORES.filter((x) => SECTORES_CON_RETRABAJO.includes(x.id)).map((x) => <option key={x.id} value={x.id}>{x.nombre}</option>)}
            </select>
            <select className="select" value={periodoPiezas} onChange={(e) => setPeriodoPiezas(e.target.value as PeriodoPiezas)}>
              <option value="7d">Últimos 7 días</option>
              <option value="mes_actual">Este mes</option>
              <option value="mes_anterior">Mes anterior</option>
            </select>
          </div>
          {piezas.length === 0
            ? <div className="empty">No hay piezas terminadas con estos filtros.</div>
            : piezas.map((t) => {
              const ctrl = porId.get(idControlTarea(t.id))
              const semi = componentePorCodigo(t.componenteCodigo)?.descripcion
              return (
                <div className="card" key={t.id}>
                  <div className="card-header">
                    <div>
                      <h3>{semi ?? t.modelo}{semi && semi !== t.modelo ? <span className="meta"> · {t.modelo}</span> : null}</h3>
                      <div className="meta">
                        {sectorById(t.sectorId)?.nombre ?? t.sectorId}{t.nroTransformador ? ` · N° ${t.nroTransformador}` : ''}
                        {t.datosBobinado?.codigoBobina ? ` · bobina ${t.datosBobinado.codigoBobina}` : ''}
                        {' · '}{nombreUsuario.get(t.operarioId ?? '') ?? 'sin colaborador'} · terminó {fechaHora(t.finReal)}
                      </div>
                      {t.calidadOk === false && <div className="meta" style={{ color: 'var(--rojo)' }}>✗ {t.defecto ?? 'con defecto'}</div>}
                      {/* Los eventos de SGO solo los lee planificación (RLS): el encargado no ve este aviso. */}
                      {conExpediente.has(t.id) && <div className="meta" style={{ color: 'var(--naranja)', fontWeight: 700 }}>Tiene retrabajo abierto en SGO</div>}
                    </div>
                    {t.calidadOk === false
                      ? <span className="estado-chip" style={{ background: 'var(--rojo)', color: '#fff' }}>Con defecto</span>
                      : <span className="estado-chip" style={{ background: 'var(--estado-fin)', color: '#05230f' }}>OK</span>}
                  </div>
                  <div className="row-actions">
                    {ctrl && <button className="btn" onClick={() => setViendo(ctrl)}>Ver planilla</button>}
                    <button className="btn btn-naranja" style={{ fontWeight: 800 }}
                      onClick={() => {
                        const conNoPendiente = !!ctrl && porValidar(ctrl) && listaNo(ctrl).length > 0
                        // Planilla mía con puntos en No sin decidir: se elige punto por punto.
                        if (conNoPendiente && esMio(ctrl)) { setSub('validar'); abrirValidacion(ctrl); return }
                        // De otra área: escribe su motivo y no se toca la planilla ajena.
                        setRetrabajo({
                          origen: t, control: ctrl && !enRetrabajo(ctrl) && !conNoPendiente ? ctrl : undefined,
                          motivo: conNoPendiente ? '' : ctrl ? motivoDe(ctrl) : (t.defecto ?? ''),
                        })
                      }}>
                      🔧 Retrabajo
                    </button>
                  </div>
                </div>
              )
            })}
        </>
      )}

      {/* ---------- IDENTIFICACIÓN DE BOBINA (v2.84) ---------- */}
      {sub === 'bobinas' && (
        <>
          <div className="section-title">Pendientes de control ({bobPendControl.length})</div>
          {bobPendControl.length === 0
            ? <div className="empty">No hay tarjetas esperando tu control.</div>
            : bobPendControl.map((c) => (
              <div className="card" key={c.id} style={{ borderLeft: '5px solid var(--naranja)' }}>
                <VistaRenglones c={c} />
                <div className="row-actions" style={{ marginTop: 8 }}>
                  <button className="btn btn-verde" style={{ flex: 1, fontWeight: 800 }} onClick={() => setBobinaAbierta(c)}>Controlar y firmar</button>
                </div>
              </div>
            ))}

          <div className="section-title">Tareas terminadas sin tarjeta ({tareasSinTarjeta.length})</div>
          {tareasSinTarjeta.length === 0
            ? <div className="empty">Todas las tareas de bobinado tienen su tarjeta.</div>
            : tareasSinTarjeta.slice(0, 50).map((t) => (
              <div className="card" key={t.id}>
                <div className="meta">
                  <strong>{t.modelo}</strong> · {sectorById(t.sectorId)?.nombre ?? t.sectorId} · {nombreUsuario.get(t.operarioId ?? '') ?? 'sin colaborador'}
                  {' · '}terminó {fechaHora(t.finReal)} · cargadas {tarjetasDeTarea(controles, t).length} de {cantidadTarea(t)}
                </div>
              </div>
            ))}

          <div className="section-title">Pendientes de AT ({bobPendAT.length})</div>
          {bobPendAT.slice(0, 50).map((c) => (
            <div className="card" key={c.id}>
              <div className="meta">
                <strong>{c.datos.bt_codigo}</strong> · fase {c.datos.bt_fase} · {c.modelo} · BT: {c.datos.bt_operarios} · {fechaHora(c.completadoEn)}
              </div>
            </div>
          ))}

          <div className="section-title">Aprobadas (últimas 30)</div>
          {bobAprobadas.map((c) => (
            <div className="card" key={c.id}>
              <div className="card-header">
                <div className="meta"><strong>{c.datos.bt_codigo}</strong> · fase {c.datos.bt_fase} · {c.modelo} · Medida Ext. {c.datos.medida_ext} · {c.validadoPor} {fechaHora(c.validadoEn)}</div>
                <button className="btn" onClick={() => setBobinaAbierta(c)}>Ver</button>
              </div>
            </div>
          ))}
          <div className="meta" style={{ marginTop: 6 }}>Estados: {Object.values(ESTADO_BOBINA_LABEL).join(' → ')}</div>
        </>
      )}

      {bobinaAbierta && (
        <ModalControlBobina
          c={controles.find((x) => x.id === bobinaAbierta.id) ?? bobinaAbierta}
          onCerrar={() => setBobinaAbierta(null)}
          onHecho={(m) => { setBobinaAbierta(null); setMsg(m) }}
        />
      )}

      {retrabajo && (
        <ModalRetrabajo
          origen={retrabajo.origen}
          control={retrabajo.control}
          motivoInicial={retrabajo.motivo}
          onCerrar={() => setRetrabajo(null)}
          onHecho={(m) => { setRetrabajo(null); setValidando(null); setMsg(m) }}
        />
      )}

      {viendo && (
        <ChecklistCalidad
          formularioId={viendo.formulario}
          soloLectura
          inicial={{ respuestas: viendo.respuestas, datos: viendo.datos }}
          encabezado={<div className="meta">{pieza(viendo)}{viendo.obsEncargado ? <div>Obs. encargado: <em>{viendo.obsEncargado}</em></div> : null}</div>}
          quien={`${viendo.etapa ? ETAPA_FINAL_LABEL[viendo.etapa] : 'Completó'}: ${viendo.completadoPor ?? '—'} · ${fechaHora(viendo.completadoEn)}`}
          textoGuardar=""
          onCancelar={() => setViendo(null)}
        />
      )}

      {haciendoFinal && (
        <ChecklistCalidad
          formularioId={formularioFinal(haciendoFinal.linea)}
          constructivo={constructivoDe(haciendoFinal.modelo)}
          encabezado={<div className="meta"><strong>{haciendoFinal.modelo}</strong>{haciendoFinal.nroSerie ? ` · Serie ${haciendoFinal.nroSerie}` : ''} · {haciendoFinal.cliente || 'Stock'}{haciendoFinal.ot ? ` · OF ${haciendoFinal.ot}` : ''}</div>}
          quien={`${ETAPA_FINAL_LABEL.montaje}: ${usuario?.nombre ?? ''}`}
          textoGuardar="Guardar control final"
          onGuardar={(r) => guardarFinal(haciendoFinal, r)}
          onCancelar={() => setHaciendoFinal(null)}
        />
      )}
    </div>
  )
}
