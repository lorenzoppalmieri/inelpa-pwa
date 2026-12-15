import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { useAuth } from '../auth/AuthContext'
import { esSuperAdmin } from '../auth/roles'
import { guardarControlCalidad } from '../sync/syncEngine'
import { sectorById, type SectorId, type TareaLaboratorio } from '../types'
import { fechaCorta, hhmm } from '../lib/time'
import { PERIODOS_HISTORIAL, rangoReporte, enRango, type PeriodoReporte } from '../lib/periodoReporte'
import ChecklistCalidad, { type ResultadoChecklist } from './ChecklistCalidad'
import { FORMULARIOS_CALIDAD, formularioPorId, itemsDe, type FormularioId } from './formularios'
import {
  ETAPA_FINAL_LABEL, formularioFinal, idControlFinal, porValidar, type ControlCalidad,
} from './controles'

// ============================================================
// v2.80 — CALIDAD (encargados y planificación).
//
//  · Por validar: los controles de Herrería y de Lavado/Pintura llevan la
//    firma del Encargado de Herrería. Acá los revisa y los firma.
//  · Control final: la hoja 2 de Montaje, por trafo. Columna del Encargado de
//    Montaje (la de Producto Terminado se hace desde la ficha de Despacho).
//  · Registro: todas las planillas completadas, con búsqueda y detalle.
//
// Un encargado ve lo de SUS sectores; planificación y super admin, todo.
// ============================================================

/** El control final arranca con esta versión de la app: los trafos de antes
 *  no aparecen como pendientes (no tendría sentido controlarlos ahora). */
export const INICIO_CONTROL_FINAL = '2026-12-15'

type Sub = 'validar' | 'final' | 'registro'

const chipResultado = (c: ControlCalidad) => (
  <span className="estado-chip" style={{ background: c.resultado === 'ok' ? 'var(--estado-fin)' : 'var(--rojo)', color: c.resultado === 'ok' ? '#05230f' : '#fff' }}>
    {c.resultado === 'ok' ? 'Todo OK' : `${c.itemsNo} en No`}
  </span>
)

export function nombreFormulario(c: ControlCalidad): string {
  const f = formularioPorId(c.formulario)
  const base = f?.titulo ?? c.formulario
  return c.etapa ? `${base} · ${ETAPA_FINAL_LABEL[c.etapa]}` : base
}

/** Los puntos en No de un control, con su observación. */
export function listaNo(c: ControlCalidad) {
  const f = formularioPorId(c.formulario)
  if (!f) return []
  return itemsDe(f).filter((it) => c.respuestas[it.cod]?.r === 'no')
    .map((it) => ({ cod: it.cod, texto: it.texto, obs: c.respuestas[it.cod]?.obs ?? (it.medicion ? `medido ${c.datos[it.medicion.campo] ?? '—'} ${it.medicion.unidad}` : undefined) }))
}

export default function CalidadView() {
  const { usuario } = useAuth()
  const todos = esSuperAdmin(usuario) || usuario?.rol === 'planificador'
  const misSectores = new Set<SectorId>(usuario?.sectores ?? [])
  const controles = useLiveQuery(() => db.controlesCalidad.toArray(), []) ?? []
  const fichasLab = useLiveQuery(() => db.laboratorio.toArray(), []) ?? []

  const [sub, setSub] = useState<Sub>('validar')
  const [viendo, setViendo] = useState<ControlCalidad | null>(null)
  const [validando, setValidando] = useState<{ id: string; obs: string } | null>(null)
  const [haciendoFinal, setHaciendoFinal] = useState<TareaLaboratorio | null>(null)
  const [periodo, setPeriodo] = useState<PeriodoReporte>('mes_actual')
  const [buscar, setBuscar] = useState('')
  const [filtroForm, setFiltroForm] = useState<'todos' | FormularioId>('todos')
  const [msg, setMsg] = useState('')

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
      .filter((c) => enRango(c.completadoEn ?? c.actualizado, r.desde, r.hasta))
      .filter((c) => filtroForm === 'todos' || c.formulario === filtroForm)
      .filter((c) => !q || `${c.modelo ?? ''} ${c.nroSerie ?? ''} ${c.ot ?? ''} ${c.completadoPor ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => ((b.completadoEn ?? '') < (a.completadoEn ?? '') ? -1 : 1))
  }, [controles, periodo, buscar, filtroForm, usuario])

  async function validar(c: ControlCalidad) {
    if (!validando || validando.id !== c.id) return
    const ahora = new Date().toISOString()
    await guardarControlCalidad({ ...c, validadoPor: usuario?.usuario, validadoEn: ahora, obsEncargado: validando.obs.trim() || undefined, actualizado: ahora })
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
        <button className={'tab' + (sub === 'validar' ? ' active' : '')} onClick={() => setSub('validar')}>Por validar ({pendientesValidar.length})</button>
        <button className={'tab' + (sub === 'final' ? ' active' : '')} onClick={() => setSub('final')}>Control final ({nFinalPend})</button>
        <button className={'tab' + (sub === 'registro' ? ' active' : '')} onClick={() => setSub('registro')}>Registro</button>
      </div>
      {msg && <div className="card" style={{ borderLeft: '4px solid var(--azul-claro)' }}><div className="meta" style={{ fontWeight: 700 }}>{msg}</div></div>}

      {/* ---------- POR VALIDAR ---------- */}
      {sub === 'validar' && (pendientesValidar.length === 0
        ? <div className="empty">No hay controles esperando tu firma.</div>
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
              {nos.length > 0 && (
                <div style={{ margin: '6px 0' }}>
                  {nos.map((n) => <div key={n.cod} className="meta" style={{ color: 'var(--rojo)' }}>✗ {n.cod}) {n.texto}{n.obs ? ` — ${n.obs}` : ''}</div>)}
                </div>
              )}
              {abierto ? (
                <div style={{ marginTop: 8 }}>
                  <label className="meta">Observaciones del encargado (opcional)</label>
                  <textarea className="input" rows={2} value={validando?.obs ?? ''} autoFocus
                    onChange={(e) => setValidando({ id: c.id, obs: e.target.value })} style={{ width: '100%' }} />
                  <div className="row-actions" style={{ marginTop: 8 }}>
                    <button className="btn" style={{ flex: 1 }} onClick={() => setValidando(null)}>Cancelar</button>
                    <button className="btn btn-verde" style={{ flex: 2, fontWeight: 800 }} onClick={() => void validar(c)}>Firmar control</button>
                  </div>
                </div>
              ) : (
                <div className="row-actions">
                  <button className="btn" onClick={() => setViendo(c)}>Ver planilla</button>
                  <button className="btn btn-verde" style={{ flex: 1, fontWeight: 800 }} onClick={() => setValidando({ id: c.id, obs: '' })}>✓ Validar y firmar</button>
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
                      {formularioPorId(c.formulario)?.requiereValidacion && (c.validadoEn
                        ? <> · firmó <strong>{c.validadoPor}</strong> {fechaHora(c.validadoEn)}</>
                        : <strong style={{ color: 'var(--naranja)' }}> · sin firma del encargado</strong>)}
                    </div>
                  </div>
                  {chipResultado(c)}
                </div>
                <div className="row-actions"><button className="btn" onClick={() => setViendo(c)}>Ver planilla</button></div>
              </div>
            ))}
        </>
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
