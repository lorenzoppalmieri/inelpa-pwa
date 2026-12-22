import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { useAuth } from '../auth/AuthContext'
import { guardarControlCalidad } from '../sync/syncEngine'
import type { Tarea } from '../types'
import { fechaCorta, hhmm } from '../lib/time'
import { cantidadTarea } from './bobinasEsperadas'
import { modeloPorNombre } from '../data/catalogo'
import type { ControlCalidad } from './controles'
import {
  FORM_BOBINA, ESTADO_BOBINA_LABEL, aprobarTarjeta, completarAT, estadoBobina, etapaDeSector,
  faltantesRenglon, materialCorto, nuevaTarjetaBT, pendientesDeAT, renglon, tarjetasDeTarea,
  type EtapaBobina, type RenglonBobina,
} from './bobinas'

// ============================================================
// v2.84 — TARJETA "IDENTIFICACIÓN DE BOBINA" (pantallas).
//   · ModalTarjetaOperario: BT crea la tarjeta; AT elige la pendiente y la
//     completa. Se abre desde la tarea YA finalizada.
//   · ModalControlBobina: el Encargado de Bobinado controla, carga Medida Ext.
//     y firma (o solo la mira, si ya está aprobada).
//   · VistaRenglones: los renglones BT/AT como en la planilla.
// ============================================================

const fh = (iso?: string) => (iso ? `${fechaCorta(iso)} ${hhmm(iso)}` : '—')
const vacio: RenglonBobina = { operarios: '', codigo: '', version: '1', fase: '', obs: '' }

export function useTarjetasBobina(): ControlCalidad[] {
  return useLiveQuery(() => db.controlesCalidad.where('formulario').equals(FORM_BOBINA).toArray(), []) ?? []
}

/** Los renglones BT y AT (solo lectura), con el bloque inferior. */
export function VistaRenglones({ c }: { c: ControlCalidad }) {
  const fila = (e: EtapaBobina) => {
    const r = renglon(c, e)
    return (
      <tr key={e}>
        <td style={{ fontWeight: 900 }}>{e.toUpperCase()}</td>
        {r ? (
          <>
            <td>{r.operarios}</td><td>{r.codigo}</td><td>{r.version}</td><td>{r.fase}</td>
            <td className="meta">{r.firmaNombre ?? r.firmaPor} · {fh(r.firmaEn)}</td>
          </>
        ) : <td colSpan={5} className="meta" style={{ color: 'var(--naranja)' }}>pendiente</td>}
      </tr>
    )
  }
  const obs = (['bt', 'at'] as EtapaBobina[]).map((e) => renglon(c, e)).filter((r) => r?.obs)
  return (
    <div>
      <div className="meta">Modelo <strong>{c.modelo ?? '—'}</strong> · Material <strong>{c.datos.material ?? '—'}</strong>{c.ot ? ` · OF ${c.ot}` : ''}</div>
      <div style={{ overflowX: 'auto' }}>
        <table className="tabla-detalle" style={{ width: '100%', marginTop: 6, fontSize: '.85rem' }}>
          <thead><tr><th></th><th>Operario</th><th>Código</th><th>Versión</th><th>Fase</th><th>Firma colab.</th></tr></thead>
          <tbody>{fila('bt')}{fila('at')}</tbody>
        </table>
      </div>
      {obs.map((r, i) => <div key={i} className="meta">Obs. {r!.firmaNombre ?? r!.firmaPor}: <em>{r!.obs}</em></div>)}
      {(c.datos.rel_1 || c.datos.rel_2 || c.datos.rel_3) && (
        <div className="meta">Valor de relación · F1 <strong>{c.datos.rel_1 ?? '—'}</strong> · F2 <strong>{c.datos.rel_2 ?? '—'}</strong> · F3 <strong>{c.datos.rel_3 ?? '—'}</strong></div>
      )}
      {c.datos.medida_ext && <div className="meta">Medida Ext.: <strong>{c.datos.medida_ext}</strong></div>}
      {c.obsEncargado && <div className="meta">Obs. encargado: <em>{c.obsEncargado}</em></div>}
      <div className="meta" style={{ marginTop: 4 }}>
        Estado: <strong>{ESTADO_BOBINA_LABEL[estadoBobina(c)]}</strong>
        {c.validadoEn ? ` · Firma control: ${c.validadoPor} ${fh(c.validadoEn)}` : ''}
      </div>
    </div>
  )
}

function CamposRenglon({ r, set, bloqueado }: { r: RenglonBobina; set: (r: RenglonBobina) => void; bloqueado?: boolean }) {
  return (
    <>
      <div className="form-grid">
        <div className="field">
          <label>Operario/s * <span className="meta">(si fueron dos: "Jalil / Rodriguez")</span></label>
          <input className="input" value={r.operarios} disabled={bloqueado} onChange={(e) => set({ ...r, operarios: e.target.value })} />
        </div>
        <div className="field"><label>Código *</label><input className="input" value={r.codigo} disabled={bloqueado} placeholder="ej. M15 - …" onChange={(e) => set({ ...r, codigo: e.target.value })} /></div>
        <div className="field"><label>Versión *</label><input className="input" value={r.version} disabled={bloqueado} onChange={(e) => set({ ...r, version: e.target.value })} /></div>
      </div>
      <div className="field">
        <label>N° de fase *</label>
        <div className="row-actions">
          {['1', '2', '3'].map((f) => (
            <button key={f} type="button" disabled={bloqueado} className={'btn' + (r.fase === f ? ' btn-primary' : '')}
              style={{ minWidth: 64, minHeight: 48, fontSize: '1.1rem', fontWeight: 900 }} onClick={() => set({ ...r, fase: f })}>{f}</button>
          ))}
        </div>
      </div>
      <div className="field">
        <label>Observaciones</label>
        <input className="input" value={r.obs ?? ''} disabled={bloqueado} placeholder="ej. 2 soldaduras" onChange={(e) => set({ ...r, obs: e.target.value })} />
      </div>
    </>
  )
}

function CamposRelacion({ rel, set }: { rel: { f1: string; f2: string; f3: string }; set: (x: { f1: string; f2: string; f3: string }) => void }) {
  return (
    <div className="form-grid">
      {(['f1', 'f2', 'f3'] as const).map((k, i) => (
        <div className="field" key={k}>
          <label>Valor de relación F{i + 1}</label>
          <input className="input" inputMode="decimal" value={rel[k]} onChange={(e) => set({ ...rel, [k]: e.target.value })} />
        </div>
      ))}
    </div>
  )
}

/** El operario de BT o AT completa su renglón (tarea ya finalizada). */
export function ModalTarjetaOperario({ tarea, onCerrar }: { tarea: Tarea; onCerrar: () => void }) {
  const { usuario } = useAuth()
  const etapa = etapaDeSector(tarea.sectorId)
  const tarjetas = useTarjetasBobina()
  const orden = useLiveQuery(() => (tarea.ordenId ? db.ordenes.get(tarea.ordenId) : undefined), [tarea.ordenId])
  const cargadas = tarjetasDeTarea(tarjetas, tarea)
  const esperadas = cantidadTarea(tarea)

  const [r, setR] = useState<RenglonBobina>({ ...vacio, operarios: usuario?.nombre ?? '' })
  const [material, setMaterial] = useState<string>('')
  const [rel, setRel] = useState({ f1: '', f2: '', f3: '' })
  const [elegida, setElegida] = useState<ControlCalidad | null>(null)
  const [buscar, setBuscar] = useState('')
  const [guardando, setGuardando] = useState(false)
  const [msg, setMsg] = useState('')

  const materialSugerido = materialCorto(orden?.material ?? modeloPorNombre(tarea.modelo)?.material)
  const mat = material || materialSugerido || ''
  const pendientes = useMemo(() => {
    const q = buscar.trim().toLowerCase()
    return pendientesDeAT(tarjetas, tarea.modelo)
      .filter((c) => !q || `${c.modelo ?? ''} ${c.datos.bt_codigo ?? ''} ${c.datos.bt_operarios ?? ''}`.toLowerCase().includes(q))
  }, [tarjetas, tarea.modelo, buscar])

  const falta = faltantesRenglon(r)
  if (!etapa || !usuario) return null

  function elegir(c: ControlCalidad) {
    setElegida(c)
    // Lo más probable es que AT siga con el mismo código, versión y fase.
    setR({ operarios: usuario?.nombre ?? '', codigo: c.datos.bt_codigo ?? '', version: c.datos.bt_version ?? '1', fase: c.datos.bt_fase ?? '', obs: '' })
  }

  async function guardar() {
    if (falta.length || !usuario) return
    setGuardando(true)
    if (etapa === 'bt') {
      await guardarControlCalidad(nuevaTarjetaBT({
        tarea, ot: orden?.nroOrden, material: mat || undefined, r, firmaPor: usuario.usuario, firmaNombre: usuario.nombre,
      }))
      setMsg(`Tarjeta ${r.codigo} · fase ${r.fase} guardada. Queda pendiente de AT.`)
    } else if (elegida) {
      await guardarControlCalidad(completarAT(elegida, { tareaId: tarea.id, r, relacion: rel, firmaPor: usuario.usuario, firmaNombre: usuario.nombre }))
      setMsg(`Tarjeta ${r.codigo} completada. Le llegó al encargado para el control.`)
      setElegida(null)
    }
    setR({ ...vacio, operarios: usuario.nombre })
    setRel({ f1: '', f2: '', f3: '' })
    setGuardando(false)
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-flex" style={{ maxWidth: 760, width: '96%', maxHeight: '94vh' }}>
        <div className="modal-head">
          <div style={{ fontWeight: 900, fontSize: '1.1rem' }}>Identificación de bobina · renglón {etapa.toUpperCase()}</div>
          <div className="meta">{tarea.modelo}{orden?.nroOrden ? ` · OF ${orden.nroOrden}` : ''} · cargadas desde esta tarea: <strong>{cargadas.length} de {esperadas}</strong></div>
        </div>
        <div className="modal-cuerpo">
          {msg && <div className="card" style={{ borderLeft: '4px solid var(--estado-fin)' }}><div className="meta" style={{ fontWeight: 700 }}>{msg}</div></div>}
          {cargadas.length > 0 && (
            <div className="meta" style={{ marginBottom: 8 }}>
              Ya cargadas: {cargadas.map((c) => `${c.datos[`${etapa}_codigo`]} (F${c.datos[`${etapa}_fase`]})`).join(' · ')}
            </div>
          )}

          {etapa === 'bt' && (
            <>
              <div className="field">
                <label>Material</label>
                <div className="row-actions">
                  {['Al', 'Cu'].map((m) => (
                    <button key={m} type="button" className={'btn' + (mat === m ? ' btn-primary' : '')} style={{ minWidth: 72, minHeight: 44, fontWeight: 800 }} onClick={() => setMaterial(m)}>{m}</button>
                  ))}
                </div>
              </div>
              <CamposRenglon r={r} set={setR} />
            </>
          )}

          {etapa === 'at' && !elegida && (
            <>
              <div className="section-title" style={{ marginTop: 0 }}>¿Qué bobina es? Elegí la tarjeta que dejó BT</div>
              <input className="input" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="Buscar por código, modelo u operario de BT…" style={{ width: '100%', marginBottom: 8 }} />
              {pendientes.length === 0
                ? <div className="empty">No hay tarjetas pendientes de AT. Si la bobina no tiene tarjeta de BT, avisá a tu encargado.</div>
                : pendientes.slice(0, 40).map((c) => (
                  <button key={c.id} type="button" className="btn btn-bloque" style={{ justifyContent: 'space-between', marginBottom: 6, textAlign: 'left' }} onClick={() => elegir(c)}>
                    <span><strong>{c.datos.bt_codigo}</strong> · fase {c.datos.bt_fase} · {c.modelo}{c.modelo === tarea.modelo ? ' ✓' : ''}</span>
                    <span className="meta">BT: {c.datos.bt_operarios} · {fh(c.completadoEn)}</span>
                  </button>
                ))}
            </>
          )}

          {etapa === 'at' && elegida && (
            <>
              <div className="card"><VistaRenglones c={elegida} /></div>
              <div className="section-title">Renglón AT</div>
              <CamposRenglon r={r} set={setR} />
              <CamposRelacion rel={rel} set={setRel} />
              <button className="btn" onClick={() => setElegida(null)}>← Elegir otra tarjeta</button>
            </>
          )}
        </div>
        <div className="modal-pie">
          {(etapa === 'bt' || elegida) && falta.length > 0 && <div className="meta" style={{ marginBottom: 6 }}>Falta: {falta.join(', ')}</div>}
          <div className="meta" style={{ marginBottom: 6 }}>Firma: {usuario.nombre} · al guardar</div>
          <div className="row-actions">
            <button className="btn" style={{ flex: 1, minHeight: 48 }} onClick={onCerrar}>{cargadas.length ? 'Cerrar' : 'Más tarde'}</button>
            {(etapa === 'bt' || elegida) && (
              <button className="btn btn-verde" style={{ flex: 2, minHeight: 48, fontWeight: 900 }} disabled={falta.length > 0 || guardando} onClick={() => void guardar()}>
                {guardando ? 'Guardando…' : 'Guardar y firmar'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

/** Control del Encargado de Bobinado (o solo lectura si ya está aprobada). */
export function ModalControlBobina({ c, onCerrar, onHecho }: { c: ControlCalidad; onCerrar: () => void; onHecho?: (m: string) => void }) {
  const { usuario } = useAuth()
  const aprobada = estadoBobina(c) === 'aprobada'
  const puede = !aprobada && estadoBobina(c) === 'pendiente_control'
  const [medida, setMedida] = useState(c.datos.medida_ext ?? '')
  const [rel, setRel] = useState({ f1: c.datos.rel_1 ?? '', f2: c.datos.rel_2 ?? '', f3: c.datos.rel_3 ?? '' })
  const [obs, setObs] = useState(c.obsEncargado ?? '')
  const [guardando, setGuardando] = useState(false)

  async function aprobar() {
    if (!usuario || !medida.trim()) return
    setGuardando(true)
    await guardarControlCalidad(aprobarTarjeta(c, { medidaExt: medida, relacion: rel, obs, usuario: usuario.usuario }))
    setGuardando(false)
    onHecho?.(`Tarjeta ${c.datos.bt_codigo ?? ''} aprobada y firmada.`)
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-flex" style={{ maxWidth: 760, width: '96%', maxHeight: '94vh' }}>
        <div className="modal-head"><div style={{ fontWeight: 900, fontSize: '1.1rem' }}>Identificación de bobina{puede ? ' · Control del encargado' : ''}</div></div>
        <div className="modal-cuerpo">
          <VistaRenglones c={c} />
          {puede && (
            <>
              <div className="section-title">Control</div>
              <CamposRelacion rel={rel} set={setRel} />
              <div className="field" style={{ background: 'rgba(250,204,21,.14)', borderRadius: 10, padding: 8 }}>
                <label style={{ fontWeight: 800 }}>Medida Ext. *</label>
                <input className="input" inputMode="decimal" value={medida} onChange={(e) => setMedida(e.target.value)} style={{ fontSize: '1.2rem', fontWeight: 800 }} />
              </div>
              <div className="field"><label>Observaciones del encargado</label><input className="input" value={obs} onChange={(e) => setObs(e.target.value)} /></div>
            </>
          )}
        </div>
        <div className="modal-pie">
          <div className="row-actions">
            <button className="btn" style={{ flex: 1, minHeight: 48 }} onClick={onCerrar}>Cerrar</button>
            {puede && (
              <button className="btn btn-verde" style={{ flex: 2, minHeight: 48, fontWeight: 900 }} disabled={!medida.trim() || guardando} onClick={() => void aprobar()}>
                {guardando ? 'Guardando…' : 'Aprobar y firmar control'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
