import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import type { Feriado } from '../../types'
import { guardarFeriado, eliminarFeriado } from '../../sync/syncEngine'
import { horarioEstandar, esSabadoDevolucion } from '../../lib/calendario'

// ------------------------------------------------------------
// Feriados / días no laborables (v1.17) y JORNADA REDUCIDA (v2.89).
// Los carga el planificador; el motor de calendario los aplica en TODA la app.
//  - Día completo: la planta no trabaja (como siempre).
//  - Jornada especial: la planta trabaja solo de `horaDesde` a `horaHasta`.
// ------------------------------------------------------------
const aMin = (h: string) => { const [a, b] = h.split(':').map(Number); return a * 60 + b }
const HASTA_MAX = '17:00' // el Gantt dibuja hasta las 17:00

/** Motivo por el que NO se puede guardar esa jornada, o '' si está bien. */
export function errorJornada(fecha: string, desde: string, hasta: string): string {
  if (!fecha) return 'Elegí una fecha.'
  if (!desde || !hasta) return 'Completá las dos horas.'
  if (aMin(hasta) <= aMin(desde)) return '"Trabaja hasta" tiene que ser después de "Trabaja desde".'
  if (aMin(hasta) > aMin(HASTA_MAX)) return `"Trabaja hasta" no puede pasar de las ${HASTA_MAX}.`
  const d = new Date(`${fecha}T12:00:00`)
  if ((d.getDay() === 0 || d.getDay() === 6) && !esSabadoDevolucion(d)) return 'Ese día es fin de semana: la planta ya figura cerrada.'
  return ''
}

export default function PanelFeriados() {
  const feriados = useLiveQuery(() => db.feriados.orderBy('fecha').toArray(), []) ?? []
  const [fecha, setFecha] = useState('')
  const [descripcion, setDescripcion] = useState('')
  const [reducida, setReducida] = useState(false)
  const [desde, setDesde] = useState('07:00')
  const [hasta, setHasta] = useState('')
  const [msg, setMsg] = useState('')

  const previo = feriados.find((f) => f.id === fecha)
  const error = reducida && fecha && hasta ? errorJornada(fecha, desde, hasta) : ''

  function elegirFecha(f: string) {
    setFecha(f); setMsg('')
    const std = f ? horarioEstandar(new Date(`${f}T12:00:00`)) : null
    if (std) setDesde(std.desde)
  }

  async function agregar() {
    if (!fecha) { setMsg('Elegí una fecha.'); return }
    const base = { id: fecha, fecha, descripcion: descripcion.trim() || undefined, actualizado: new Date().toISOString() }
    if (reducida) {
      const e = errorJornada(fecha, desde, hasta)
      if (e) { setMsg(e); return }
      await guardarFeriado({ ...base, esJornadaReducida: true, horaDesde: desde, horaHasta: hasta })
      setMsg(`Jornada especial del ${fecha} guardada: la planta trabaja de ${desde} a ${hasta}.`)
    } else {
      // `false` explícito solo si pisa una jornada especial: así se limpian sus horas.
      await guardarFeriado(previo?.esJornadaReducida ? { ...base, esJornadaReducida: false } : base)
      setMsg(`Feriado ${fecha} guardado. Ese día queda como NO laborable en toda la planta.`)
    }
    setDescripcion(''); setFecha(''); setHasta(''); setReducida(false)
  }
  async function borrar(f: Feriado) {
    const que = f.esJornadaReducida ? 'la jornada especial' : 'el feriado'
    if (!window.confirm(`¿Quitar ${que} del ${f.fecha}? Ese día volverá a tener el horario normal.`)) return
    await eliminarFeriado(f.id)
  }

  const hoyISO = new Date().toLocaleDateString('en-CA')
  return (
    <>
      <div className="card">
        <div className="section-title">Feriados / días no laborables</div>
        <div className="seg" style={{ marginBottom: 12, flexWrap: 'wrap' }}>
          <button type="button" className={'seg-btn' + (!reducida ? ' on' : '')} style={{ minHeight: 44 }} aria-pressed={!reducida} onClick={() => setReducida(false)}>Día completo (no se trabaja)</button>
          <button type="button" className={'seg-btn' + (reducida ? ' on' : '')} style={{ minHeight: 44 }} aria-pressed={reducida} onClick={() => setReducida(true)}>Jornada reducida / horario especial</button>
        </div>
        <div className="form-grid">
          <div className="field">
            <label>Fecha *</label>
            <input className="input" type="date" value={fecha} onChange={(e) => elegirFecha(e.target.value)} />
          </div>
          {reducida && (
            <>
              <div className="field">
                <label>Trabaja desde *</label>
                <input className="input" type="time" value={desde} onChange={(e) => setDesde(e.target.value)} />
              </div>
              <div className="field">
                <label>Trabaja hasta *</label>
                <input className="input" type="time" value={hasta} max={HASTA_MAX} onChange={(e) => setHasta(e.target.value)} />
              </div>
            </>
          )}
          <div className="field">
            <label>Descripción (opcional)</label>
            <input className="input" value={descripcion} onChange={(e) => setDescripcion(e.target.value)} placeholder={reducida ? 'ej. Nochebuena' : 'ej. Día del Trabajador'} />
          </div>
        </div>
        <div className="meta" style={{ marginBottom: 10 }}>
          {reducida
            ? 'Fuera de ese horario no se agendan tareas y no suman tiempo ni demoras.'
            : 'Ese día no se agendan tareas y no cuenta para los KPIs.'}
          {previo ? ' Ya hay algo cargado en esa fecha: se reemplaza.' : ''}
        </div>
        {error && <div className="error-msg" style={{ textAlign: 'left', marginBottom: 10 }}>{error}</div>}
        <button className="btn btn-primary btn-bloque" onClick={() => void agregar()} disabled={!fecha || (reducida && (!desde || !hasta || !!error))}>
          {reducida ? '＋ Agregar jornada especial' : '＋ Agregar feriado'}
        </button>
        {msg && <div className="meta" style={{ marginTop: 10 }}>{msg}</div>}
      </div>

      <div className="section-title">Feriados cargados ({feriados.length})</div>
      {feriados.length === 0
        ? <div className="empty">No hay feriados cargados.</div>
        : feriados.map((f) => {
            const pasado = f.fecha < hoyISO
            return (
              <div className="card" key={f.id} style={{ opacity: pasado ? 0.55 : 1 }}>
                <div className="card-header">
                  <div>
                    <h3>📅 {f.fecha}{pasado ? ' · (pasado)' : ''}</h3>
                    <span className={'estado-chip ' + (f.esJornadaReducida ? 'e-pausa' : 'e-pendiente')} style={{ display: 'inline-block', marginTop: 4 }}>
                      {f.esJornadaReducida ? `Jornada especial (${f.horaDesde} a ${f.horaHasta})` : 'Día completo'}
                    </span>
                    {f.descripcion && <div className="meta" style={{ marginTop: 4 }}>{f.descripcion}</div>}
                  </div>
                  <button className="btn btn-rojo" onClick={() => void borrar(f)}>🗑 Quitar</button>
                </div>
              </div>
            )
          })}
    </>
  )
}
