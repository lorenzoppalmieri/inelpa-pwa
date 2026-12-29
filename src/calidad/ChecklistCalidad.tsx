import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { CONSTRUCTIVO_LABEL, dependeDelConstructivo, FORMULARIOS_CALIDAD, itemsDe, noVaEn, type CampoCalidad, type Constructivo, type FormularioCalidad, type FormularioId, type ItemCalidad } from './formularios'
import {
  faltantes, resumenControl, respuestaEfectiva, respuestasFinales,
  type ItemNo, type RespuestaCalidad, type RespuestaItem,
} from './controles'

// ============================================================
// v2.80 — LA PLANILLA EN LA TABLET.
//
// Misma planilla que en papel: cada punto se marca OK, No o N/A (v2.85: "No
// aplica" está en TODOS los puntos; hay modelos que no llevan ese componente y
// se marcaban como No). Un "No" pide una observación corta. Los
// espesores de pintura se miden: el OK/No sale solo del valor contra la
// tolerancia.
//
// No se puede guardar a medias: hasta que todo esté respondido, el botón dice
// cuántos puntos faltan. Botones grandes: se usa con guantes y de pie.
// ============================================================

export interface ResultadoChecklist {
  formulario: FormularioCalidad
  respuestas: Record<string, RespuestaCalidad>
  datos: Record<string, string>
  resultado: 'ok' | 'con_no'
  noItems: ItemNo[]
}

const BOTONES: { r: RespuestaItem; label: string; on: string; fg: string }[] = [
  { r: 'ok', label: 'OK', on: 'var(--estado-fin)', fg: '#05230f' },
  { r: 'no', label: 'No', on: 'var(--rojo)', fg: '#fff' },
  { r: 'na', label: 'N/A', on: '#64748b', fg: '#fff' },
]

export default function ChecklistCalidad({
  formularioId, elegirHerreria = false, encabezado, quien, inicial, textoGuardar, soloLectura = false,
  constructivo: constructivoInicial, sugeridos, onGuardar, onCancelar,
}: {
  formularioId?: FormularioId | 'ident_bobina' | 'retrabajo'
  /** Soldadura Distribución con pieza no identificada: primero se elige tapa/tanque o cuba. */
  elegirHerreria?: boolean
  encabezado?: ReactNode
  /** "Colaborador: Juan Pérez" / "Encargado de Montaje: ..." */
  quien?: string
  inicial?: { respuestas: Record<string, RespuestaCalidad>; datos: Record<string, string> }
  textoGuardar: string
  soloLectura?: boolean
  /** v2.91: Llenado Integral o con tanque, si se pudo leer del modelo. */
  constructivo?: Constructivo
  /** v3.05: datos que ya se conocen (lotes de bobinas). Llenan solo casilleros vacíos. */
  sugeridos?: Record<string, string>
  onGuardar?: (r: ResultadoChecklist) => void | Promise<void>
  onCancelar: () => void
}) {
  const [elegido, setElegido] = useState<FormularioId | undefined>(formularioId === 'ident_bobina' || formularioId === 'retrabajo' ? undefined : formularioId)
  const [respuestas, setRespuestas] = useState<Record<string, RespuestaCalidad>>(inicial?.respuestas ?? {})
  const [datos, setDatos] = useState<Record<string, string>>(inicial?.datos ?? {})
  const [guardando, setGuardando] = useState(false)
  const f = elegido ? FORMULARIOS_CALIDAD[elegido] : undefined

  // v2.91: los puntos de la otra variante (Llenado Integral / con tanque) salen
  // en N/A. Si el modelo no lo dice, lo elige quien completa la planilla.
  const [constructivo, setConstructivo] = useState<Constructivo | undefined>(constructivoInicial)
  const pideConstructivo = !soloLectura && dependeDelConstructivo(elegido)
  const noVan = pideConstructivo && elegido && constructivo ? noVaEn(elegido, constructivo) : []
  useEffect(() => {
    if (!pideConstructivo || !elegido || !constructivo) return
    const otros = noVaEn(elegido, constructivo === 'tanque' ? 'llenado_integral' : 'tanque')
    setRespuestas((prev) => {
      const n = { ...prev }
      for (const cod of otros) if (n[cod]?.r === 'na') delete n[cod]
      for (const cod of noVaEn(elegido, constructivo)) n[cod] = { r: 'na' }
      return n
    })
  }, [pideConstructivo, elegido, constructivo])

  // v3.05: pueden llegar después de abrir la planilla; nunca pisan lo escrito.
  useEffect(() => {
    if (!sugeridos || soloLectura) return
    setDatos((d) => {
      const n = { ...d }
      for (const [k, v] of Object.entries(sugeridos)) if (!n[k]?.trim()) n[k] = v
      return n
    })
  }, [sugeridos, soloLectura])

  const falta = useMemo(() => (f ? faltantes(f, respuestas, datos) : []), [f, respuestas, datos])
  const resumen = useMemo(() => (f ? resumenControl(f, respuestas, datos) : null), [f, respuestas, datos])
  const total = f ? itemsDe(f).length : 0
  const respondidos = f ? itemsDe(f).filter((it) => respuestaEfectiva(it, respuestas, datos)).length : 0

  function marcar(it: ItemCalidad, r: RespuestaItem) {
    if (soloLectura) return
    // Un punto medible en N/A no lleva valor.
    if (r === 'na' && it.medicion) setDatos((d) => { const n = { ...d }; delete n[it.medicion!.campo]; return n })
    setRespuestas((prev) => {
      const actual = prev[it.cod]
      // Tocar de nuevo la misma opción la desmarca (por si fue sin querer).
      if (actual?.r === r) { const n = { ...prev }; delete n[it.cod]; return n }
      return { ...prev, [it.cod]: { r, obs: r === 'no' ? actual?.obs : undefined } }
    })
  }
  function obs(cod: string, texto: string) {
    setRespuestas((prev) => ({ ...prev, [cod]: { ...(prev[cod] ?? { r: 'no' }), obs: texto } }))
  }

  async function guardar() {
    if (!f || !resumen || falta.length || !onGuardar) return
    setGuardando(true)
    try {
      await onGuardar({
        formulario: f,
        respuestas: respuestasFinales(f, respuestas, datos),
        datos: Object.fromEntries(Object.entries(datos).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== '')),
        resultado: resumen.resultado,
        noItems: resumen.noItems,
      })
    } finally {
      setGuardando(false)
    }
  }

  // ---------- Paso previo: qué pieza de herrería es ----------
  if (!f && elegirHerreria) {
    return (
      <div className="modal-overlay" onClick={onCancelar}>
        <div className="modal" onClick={(e) => e.stopPropagation()}>
          <h2 style={{ marginTop: 0 }}>Control de calidad</h2>
          {encabezado}
          <div className="meta" style={{ margin: '10px 0' }}>¿Qué pieza terminaste?</div>
          <div className="row-actions">
            <button className="btn btn-primary" style={{ flex: 1, minHeight: 64, fontSize: '1.1rem', fontWeight: 800 }} onClick={() => setElegido('herr_tapa_tanque')}>Tapa / Tanque</button>
            <button className="btn btn-primary" style={{ flex: 1, minHeight: 64, fontSize: '1.1rem', fontWeight: 800 }} onClick={() => setElegido('herr_cuba')}>Cuba</button>
          </div>
          <button className="btn btn-bloque" style={{ marginTop: 12 }} onClick={onCancelar}>Cancelar</button>
        </div>
      </div>
    )
  }
  if (!f) return null

  const campo = (c: CampoCalidad) => (
    <div className="field" key={c.key}>
      <label>{c.etiqueta}{c.obligatorio ? ' *' : ''}</label>
      <input className="input" type={c.tipo === 'hora' ? 'time' : 'text'} inputMode={c.decimal ? 'decimal' : undefined}
        value={datos[c.key] ?? ''} placeholder={c.placeholder}
        disabled={soloLectura} onChange={(e) => setDatos((d) => ({ ...d, [c.key]: e.target.value }))} />
    </div>
  )

  let grupoPrevio: string | undefined
  const fila = (it: ItemCalidad) => {
    const r = respuestaEfectiva(it, respuestas, datos)
    const cabeceraGrupo = it.grupo && it.grupo !== grupoPrevio
    grupoPrevio = it.grupo
    return (
      <div key={it.cod}>
        {cabeceraGrupo && <div className="meta" style={{ fontWeight: 800, textTransform: 'uppercase', letterSpacing: '.04em', margin: '10px 0 4px' }}>{it.grupo}</div>}
        <div style={{
          display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '8px 0',
          borderBottom: '1px solid var(--borde)', paddingLeft: it.grupo ? 10 : 0,
        }}>
          <div style={{ flex: 1, minWidth: 220, fontSize: '.95rem' }}>
            <strong style={{ color: 'var(--texto-tenue)', marginRight: 6 }}>{it.cod})</strong>{it.texto}
            {r === 'na' && constructivo && noVan.includes(it.cod) && <span className="meta"> · no va en {CONSTRUCTIVO_LABEL[constructivo]}</span>}
          </div>
          {it.medicion ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input className="input" inputMode="decimal" style={{ width: 110, minHeight: 44, fontWeight: 800, textAlign: 'center' }}
                placeholder="medido" value={datos[it.medicion.campo] ?? ''} disabled={soloLectura || r === 'na'}
                onChange={(e) => setDatos((d) => ({ ...d, [it.medicion!.campo]: e.target.value }))} />
              <span className="meta">{it.medicion.unidad}</span>
              {r && r !== 'na' && <span className="estado-chip" style={{ background: r === 'ok' ? 'var(--estado-fin)' : 'var(--rojo)', color: r === 'ok' ? '#05230f' : '#fff' }}>{r === 'ok' ? 'OK' : 'Fuera de tolerancia'}</span>}
              <button type="button" disabled={soloLectura} onClick={() => marcar(it, 'na')} title="No aplica a este modelo"
                style={{
                  minWidth: 64, minHeight: 44, borderRadius: 10, cursor: 'pointer', fontWeight: 800, fontSize: '.95rem', fontFamily: 'inherit',
                  border: `2px solid ${r === 'na' ? '#64748b' : 'var(--borde)'}`, background: r === 'na' ? '#64748b' : 'transparent', color: r === 'na' ? '#fff' : 'var(--texto)',
                }}>N/A</button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 6 }}>
              {BOTONES.map((b) => {
                const on = r === b.r
                return (
                  <button key={b.r} type="button" title={b.r === 'na' ? 'No aplica a este modelo' : undefined} disabled={soloLectura} onClick={() => marcar(it, b.r)}
                    style={{
                      minWidth: 64, minHeight: 44, borderRadius: 10, cursor: 'pointer', fontWeight: 800,
                      fontSize: '.95rem', fontFamily: 'inherit',
                      border: `2px solid ${on ? b.on : 'var(--borde)'}`, background: on ? b.on : 'transparent', color: on ? b.fg : 'var(--texto)',
                    }}>
                    {b.label}
                  </button>
                )
              })}
            </div>
          )}
          {r === 'no' && !it.medicion && (
            <input className="input" style={{ flexBasis: '100%', borderColor: respuestas[it.cod]?.obs?.trim() ? undefined : 'var(--rojo)' }}
              placeholder="¿Qué encontraste? (obligatorio)" value={respuestas[it.cod]?.obs ?? ''} disabled={soloLectura}
              onChange={(e) => obs(it.cod, e.target.value)} />
          )}
          {r === 'no' && respuestas[it.cod]?.dec && (
            <div className="meta" style={{ flexBasis: '100%', fontWeight: 700, color: respuestas[it.cod].dec === 'retrabajo' ? 'var(--naranja)' : undefined }}>
              Encargado: {respuestas[it.cod].dec === 'retrabajo' ? 'mandado a retrabajo' : 'solo observación'}{respuestas[it.cod].decObs ? ` — ${respuestas[it.cod].decObs}` : ''}
            </div>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-flex" style={{ maxWidth: 900, width: '97%', maxHeight: '94vh' }}>
        <div className="modal-head">
          <div style={{ fontWeight: 900, fontSize: '1.1rem' }}>{f.titulo}</div>
          <div className="meta">{f.rit} · Versión {f.version}{quien ? ` · ${quien}` : ''}</div>
          {encabezado && <div style={{ marginTop: 6 }}>{encabezado}</div>}
        </div>

        <div className="modal-cuerpo">
          {pideConstructivo && (
            <div className="field">
              <label>{constructivo ? 'Tipo de transformador' : '¿Es Llenado Integral o con tanque de expansión? *'}</label>
              <div className="row-actions">
                {(['llenado_integral', 'tanque'] as const).map((x) => (
                  <button key={x} type="button" className={'btn' + (constructivo === x ? ' btn-primary' : '')} style={{ minHeight: 48, fontWeight: 800 }}
                    aria-pressed={constructivo === x} onClick={() => setConstructivo(x)}>{CONSTRUCTIVO_LABEL[x]}</button>
                ))}
              </div>
            </div>
          )}
          {!soloLectura && sugeridos && Object.keys(sugeridos).length > 0 && (
            <div className="meta" style={{ marginBottom: 8 }}>✓ Lotes completados con lo que entregó Logística. Compará con la pieza y corregí si no coincide.</div>
          )}
          {f.campos.length > 0 && (
            <div className="form-grid" style={{ marginBottom: 8 }}>
              {f.campos.filter((c) => !c.debajoDe).map((c) => (
                <div key={c.key}>
                  {campo(c)}
                  {f.campos.filter((x) => x.debajoDe === c.key).map(campo)}
                </div>
              ))}
            </div>
          )}
          {f.secciones.map((s) => (
            <div key={s.titulo}>
              {f.secciones.length > 1 && <div className="section-title" style={{ margin: '12px 0 4px' }}>{s.titulo}</div>}
              {s.items.map(fila)}
            </div>
          ))}
        </div>

        <div className="modal-pie">
          {!soloLectura && (
            <div className="meta" style={{ marginBottom: 8 }}>
              {respondidos} de {total} puntos
              {resumen && resumen.noItems.length > 0 && <strong style={{ color: 'var(--rojo)' }}> · {resumen.noItems.length} en No (los revisa el encargado)</strong>}
              {!resumen?.noItems.length ? null : <span> · si el modelo no lleva ese componente, marcá N/A</span>}
              {falta.length > 0 && <span> · falta: {falta.slice(0, 4).join(', ')}{falta.length > 4 ? ` y ${falta.length - 4} más` : ''}</span>}
            </div>
          )}
          <div className="row-actions">
            <button className="btn" style={{ flex: 1, minHeight: 48 }} onClick={onCancelar} disabled={guardando}>{soloLectura ? 'Cerrar' : 'Cancelar'}</button>
            {!soloLectura && (
              <button className={'btn ' + (resumen?.resultado === 'con_no' ? 'btn-naranja' : 'btn-verde')} style={{ flex: 2, minHeight: 48, fontWeight: 900 }}
                disabled={falta.length > 0 || guardando} onClick={() => void guardar()}>
                {guardando ? 'Guardando…' : falta.length > 0 ? `Faltan ${falta.length}` : textoGuardar}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
