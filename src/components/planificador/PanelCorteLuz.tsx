import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { useAuth } from '../../auth/AuthContext'
import { guardarCorteLuz, eliminarCorteLuz } from '../../sync/syncEngine'
import { resumenDeCorte, trabajandoEnRango, esCorteTotal } from '../../lib/cortesLuz'
import { fmtDur, fechaCorta, hhmm } from '../../lib/time'
import { SECTORES, sectorById, operariosParaSector, type CorteLuz, type SectorId } from '../../types'

// ============================================================
// CORTES DE LUZ (v2.12)
//
// Las tablets están enchufadas a 220 V: cuando se corta la luz se apagan, justo
// cuando el operario tendría que registrar la parada. La demora existe pero
// nadie puede cargarla, y después le aparece como "demora sin justificar" a
// alguien que no hizo nada malo.
//
// Acá el planificador carga el corte CUANDO VUELVE LA LUZ. El sistema le suma
// esa parada a toda tarea cuyo trabajo lo haya cruzado, y aparece sola en el
// Gantt y en la tarjeta del operario.
//
// La parada NO se escribe dentro de cada tarea: se deriva del corte cada vez
// que se calcula (ver `lib/cortesLuz.ts`). Por eso corregir la hora o borrar un
// corte cargado mal recalcula todo al instante, sin tocar ninguna tarea.
// ============================================================

const hoyISO = () => new Date().toLocaleDateString('en-CA')
const ahoraHHMM = () => new Date().toTimeString().slice(0, 5)

/** 'YYYY-MM-DD' + 'HH:MM' locales -> ISO. */
function aISO(fecha: string, hora: string): string {
  return new Date(`${fecha}T${hora}:00`).toISOString()
}

export default function PanelCorteLuz() {
  const { usuario } = useAuth()
  const cortes = useLiveQuery(() => db.cortesLuz.orderBy('desde').reverse().toArray(), []) ?? []
  const tareas = useLiveQuery(() => db.tareas.toArray(), []) ?? []
  const usuarios = useLiveQuery(() => db.usuarios.toArray(), []) ?? []

  const [fecha, setFecha] = useState(hoyISO())
  const [desde, setDesde] = useState('')
  const [hasta, setHasta] = useState(ahoraHHMM())
  const [sectores, setSectores] = useState<SectorId[]>([])   // sectores ENTEROS
  const [operarios, setOperarios] = useState<string[]>([])   // v2.76: personas puntuales
  const [abiertos, setAbiertos] = useState<SectorId[]>([])   // sectores desplegados
  const [nota, setNota] = useState('')
  const [msg, setMsg] = useState('')

  // Sin sectores ni personas marcadas = toda la planta.
  const toda = sectores.length === 0 && operarios.length === 0

  function alternarSector(s: SectorId) {
    setSectores((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]))
  }
  function alternarOperario(id: string) {
    setOperarios((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }
  function alternarAbierto(s: SectorId) {
    setAbiertos((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]))
  }

  const nombrePorId = useMemo(() => new Map(usuarios.map((u) => [u.id, u.nombre])), [usuarios])
  const nombreDe = (id: string) => nombrePorId.get(id) ?? id

  // v2.76 — Quién estaba trabajando en el rango cargado, por sector. Se marca
  // en el desplegable para que no haya que acordarse de memoria.
  const trabajando = useMemo(() => {
    if (!fecha || !desde || !hasta) return new Map<SectorId, Set<string>>()
    return trabajandoEnRango(aISO(fecha, desde), aISO(fecha, hasta), tareas)
  }, [fecha, desde, hasta, tareas])

  /** Personas que se ofrecen en un sector: su nómina + quien tenía tarea ahí en el rango. */
  function personasDelSector(s: SectorId): { id: string; nombre: string; trabajaba: boolean }[] {
    const enRango = trabajando.get(s) ?? new Set<string>()
    const ids = new Set<string>([...operariosParaSector(s, usuarios).map((u) => u.id), ...enRango])
    return [...ids]
      .map((id) => ({ id, nombre: nombreDe(id), trabajaba: enRango.has(id) }))
      .sort((a, b) => Number(b.trabajaba) - Number(a.trabajaba) || a.nombre.localeCompare(b.nombre))
  }

  // Vista previa ANTES de guardar: a cuántas tareas va a pegarle. Cargar un
  // corte que toca 20 tareas sin saberlo de antemano es incómodo.
  const previa = useMemo(() => {
    if (!fecha || !desde || !hasta) return null
    const c: CorteLuz = {
      id: 'previa', desde: aISO(fecha, desde), hasta: aISO(fecha, hasta),
      sectores, operarios, cargadoPor: '', actualizado: '',
    }
    if (new Date(c.hasta) <= new Date(c.desde)) return null
    return resumenDeCorte(c, tareas)
  }, [fecha, desde, hasta, sectores, operarios, tareas])

  async function registrar() {
    if (!fecha || !desde || !hasta) return
    const dISO = aISO(fecha, desde)
    const hISO = aISO(fecha, hasta)
    if (new Date(hISO) <= new Date(dISO)) {
      setMsg('La hora de vuelta tiene que ser posterior a la del corte.')
      return
    }
    const c: CorteLuz = {
      id: crypto.randomUUID(),
      desde: dISO,
      hasta: hISO,
      sectores,
      operarios,
      nota: nota.trim() || undefined,
      cargadoPor: usuario?.usuario ?? 'desconocido',
      actualizado: new Date().toISOString(),
    }
    await guardarCorteLuz(c)
    const r = resumenDeCorte(c, tareas)
    setMsg(`Corte registrado: ${fmtDur(r.minutosCorte)} de planta parada · ${r.tareasAfectadas} tarea(s) afectada(s).`)
    setNota(''); setDesde('')
  }

  async function quitar(c: CorteLuz) {
    if (!window.confirm(
      `¿Quitar el corte del ${fechaCorta(c.desde)} ${hhmm(c.desde)}–${hhmm(c.hasta)}?\n\n`
      + 'Las paradas que generó desaparecen y los tiempos vuelven a lo que eran.',
    )) return
    await eliminarCorteLuz(c.id)
    setMsg('Corte quitado. Los tiempos de esas tareas se recalcularon.')
  }

  // Informe: lo que se comunica al final del día.
  const resumenes = useMemo(
    () => cortes.map((c) => resumenDeCorte(c, tareas)),
    [cortes, tareas],
  )
  const hoy = hoyISO()
  const deHoy = resumenes.filter((r) => new Date(r.corte.desde).toLocaleDateString('en-CA') === hoy)
  const totalHoy = deHoy.reduce((a, r) => a + r.minutosCorte, 0)
  const perdidoHoy = deHoy.reduce((a, r) => a + r.minutosProductivosPerdidos, 0)

  return (
    <>
      <div className="card">
        <div className="section-title">Registrar un corte de luz</div>
        <div className="meta" style={{ marginBottom: 12 }}>
          Cuando vuelve la luz, cargá acá el rango. El sistema le suma la parada a
          <strong> todas las tareas que estaban trabajando</strong> en los sectores
          afectados, así el tiempo no le queda como demora sin justificar a nadie.
          <br />
          Aparece sola en el Gantt y en la tarjeta del operario.
        </div>

        <div className="form-grid">
          <div className="field">
            <label>Día *</label>
            <input className="input" type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} />
          </div>
          <div className="field">
            <label>Se cortó a las *</label>
            <input className="input" type="time" value={desde} onChange={(e) => setDesde(e.target.value)} />
          </div>
          <div className="field">
            <label>Volvió a las *</label>
            <input className="input" type="time" value={hasta} onChange={(e) => setHasta(e.target.value)} />
          </div>
          <div className="field">
            <label>Nota (opcional)</label>
            <input className="input" value={nota} onChange={(e) => setNota(e.target.value)}
              placeholder="ej. bajó una fase / corte programado de la EPE" />
          </div>
        </div>

        <div className="field" style={{ marginTop: 4 }}>
          <label>Sectores y personas afectados</label>
          <div className="meta" style={{ marginBottom: 6 }}>
            Sin marcar nada = <strong>toda la planta</strong>. Si se cortó un sector
            completo, marcá <strong>Sector entero</strong>. Si frenaron solo algunas
            máquinas, desplegá el sector (▸) y marcá a las personas.
            {' '}<span style={{ color: 'var(--naranja)' }}>●</span> = tenía una tarea en marcha en ese horario.
          </div>
          <div className="chips" style={{ marginBottom: 8 }}>
            <button
              className={'chip' + (toda ? ' on' : '')}
              onClick={() => { setSectores([]); setOperarios([]) }}
            >
              Toda la planta
            </button>
          </div>

          {/* v2.76 — Un renglón por sector: se despliega con sus personas. */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {SECTORES.map((s) => {
              const abierto = abiertos.includes(s.id)
              const entero = sectores.includes(s.id)
              const personas = personasDelSector(s.id)
              const marcadas = personas.filter((p) => operarios.includes(p.id)).length
              const enMarcha = personas.filter((p) => p.trabajaba).length
              return (
                <div key={s.id} style={{
                  border: '1px solid var(--borde)', borderRadius: 10, background: 'var(--panel-2)',
                  borderLeft: `4px solid ${entero || marcadas > 0 ? 'var(--azul-claro)' : 'var(--borde)'}`,
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '4px 8px' }}>
                    <button
                      type="button"
                      onClick={() => alternarAbierto(s.id)}
                      aria-expanded={abierto}
                      style={{
                        flex: 1, minWidth: 180, display: 'flex', alignItems: 'center', gap: 8,
                        background: 'none', border: 'none', color: 'var(--texto)', cursor: 'pointer',
                        fontFamily: 'inherit', fontSize: '.85rem', textAlign: 'left', minHeight: 36, padding: 0,
                      }}
                    >
                      <span aria-hidden="true" style={{ display: 'inline-block', width: 14, transition: 'transform .15s', transform: abierto ? 'rotate(90deg)' : 'none' }}>▸</span>
                      <strong>{s.nombre}</strong>
                      {enMarcha > 0 && <span className="meta" style={{ color: 'var(--naranja)' }}>● {enMarcha} en marcha</span>}
                      {!entero && marcadas > 0 && <span className="meta" style={{ color: 'var(--azul-claro)' }}>{marcadas} marcada(s)</span>}
                    </button>
                    <button
                      type="button"
                      className={'chip' + (entero ? ' on' : '')}
                      onClick={() => alternarSector(s.id)}
                    >
                      Sector entero
                    </button>
                  </div>
                  {abierto && (
                    <div style={{ padding: '4px 10px 10px 30px' }}>
                      {entero
                        ? <div className="meta">Marcaste el sector entero: les pega a todos los que estaban trabajando.</div>
                        : personas.length === 0
                          ? <div className="meta">No hay colaboradores cargados en este sector.</div>
                          : (
                            <div className="chips">
                              {personas.map((p) => (
                                <button
                                  type="button"
                                  key={p.id}
                                  className={'chip' + (operarios.includes(p.id) ? ' on' : '')}
                                  onClick={() => alternarOperario(p.id)}
                                >
                                  {p.trabajaba && <span style={{ color: operarios.includes(p.id) ? '#fff' : 'var(--naranja)' }}>● </span>}
                                  {p.nombre}
                                </button>
                              ))}
                            </div>
                          )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* Vista previa: cuántas tareas va a tocar, ANTES de guardar. */}
        {previa && (
          <div className="meta" style={{ marginTop: 10 }}>
            Va a registrar <strong>{fmtDur(previa.minutosCorte)}</strong> de planta parada
            {previa.tareasAfectadas > 0
              ? <> y afectar <strong>{previa.tareasAfectadas} tarea(s)</strong>, con {fmtDur(previa.minutosProductivosPerdidos)} de producción perdida en total.</>
              : <>. <span style={{ color: 'var(--naranja)' }}>Ninguna tarea estaba trabajando en ese rango: no va a cambiar ningún tiempo.</span></>}
          </div>
        )}

        <button className="btn btn-primary btn-bloque" onClick={() => void registrar()}
          disabled={!fecha || !desde || !hasta}>
          ⚡ Registrar corte
        </button>
        {msg && <div className="meta" style={{ marginTop: 10 }}>{msg}</div>}
      </div>

      {/* ---------- Informe del día ---------- */}
      {deHoy.length > 0 && (
        <div className="card" style={{ borderLeft: '5px solid var(--naranja)' }}>
          <div className="section-title" style={{ marginTop: 0 }}>Informe de hoy</div>
          <div style={{ fontSize: '1.05rem' }}>
            La planta estuvo parada <strong style={{ color: 'var(--naranja)' }}>{fmtDur(totalHoy)}</strong> por
            corte de luz{deHoy.length > 1 ? ` en ${deHoy.length} cortes` : ''}.
          </div>
          <div className="meta" style={{ marginTop: 6 }}>
            Producción perdida sumando todas las tareas frenadas: <strong>{fmtDur(perdidoHoy)}</strong>.
            {' '}Es más que el tiempo del corte porque cuenta cada línea que quedó detenida.
          </div>
        </div>
      )}

      <div className="section-title">Cortes registrados ({cortes.length})</div>
      {cortes.length === 0
        ? <div className="empty">No hay cortes de luz registrados.</div>
        : resumenes.map((r) => (
            <div className="card" key={r.corte.id}>
              <div className="card-header">
                <div>
                  <strong>{fechaCorta(r.corte.desde)} · {hhmm(r.corte.desde)} a {hhmm(r.corte.hasta)}</strong>
                  <span className="estado-chip" style={{ marginLeft: 8 }}>{fmtDur(r.minutosCorte)}</span>
                  <div className="sub meta">
                    {esCorteTotal(r.corte)
                      ? 'Toda la planta'
                      : [
                          ...r.corte.sectores.map((s) => sectorById(s).nombre),
                          ...(r.corte.operarios ?? []).map(nombreDe),
                        ].join(' · ')}
                    {r.corte.nota ? ` · “${r.corte.nota}”` : ''}
                  </div>
                  <div className="sub meta">
                    {r.tareasAfectadas} tarea(s) afectada(s) · {fmtDur(r.minutosProductivosPerdidos)} de producción perdida
                    {' · '}cargado por {r.corte.cargadoPor}
                  </div>
                </div>
                <button className="btn btn-rojo" onClick={() => void quitar(r.corte)}>Quitar</button>
              </div>
            </div>
          ))}
    </>
  )
}
