import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { useAuth } from '../auth/AuthContext'
import { esSuperAdmin } from '../auth/roles'
import { guardarControlCalidad, guardarEventoSGO } from '../sync/syncEngine'
import { maquinaSirveSector, operariosParaSector, sectorById, SECTORES, type SectorId, type Tarea } from '../types'
import { fechaCorta, fmtDur, hhmm } from '../lib/time'
import { AREAS_ORIGEN_RETRABAJO, CLASIFICACIONES_CAUSA_RETRABAJO } from '../sgo/retrabajos'
import { SECTORES_CON_RETRABAJO } from './retrabajo'
import { FORM_RETRABAJO } from './controles'
import {
  areaPorDefecto, armarParte, CARGA_VACIA, esMontajeSector, etiquetaSolucion, eventoDesdeRetrabajo, faltaParaCerrar, itemsRetrabajo,
  minutosFinales, nuevoItemEncargado, type CargaEncargado, type ItemRetrabajo, type Nombres,
} from './circuitoRetrabajo'

// ============================================================
// v2.91 — RETRABAJOS DEL ENCARGADO (Calidad › Retrabajos).
// Las reglas están en circuitoRetrabajo.ts; acá solo se dibuja y se guarda.
// ============================================================

/** Retrabajos del alcance del usuario (encargado: sus sectores; planificación: todo). */
export function useRetrabajosEncargado(): ItemRetrabajo[] {
  const { usuario } = useAuth()
  const tareas = useLiveQuery(() => db.tareas.toArray(), []) ?? []
  const partes = useLiveQuery(() => db.controlesCalidad.where('formulario').equals(FORM_RETRABAJO).toArray(), []) ?? []
  // Reloj: el tiempo de los que se están resolviendo avanza solo.
  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setAhora(Date.now()), 60000); return () => clearInterval(id) }, [])
  const todos = esSuperAdmin(usuario) || usuario?.rol === 'planificador'
  const mios = (usuario?.sectores ?? []).join(',')
  return useMemo(() => {
    const s = new Set(mios.split(','))
    return itemsRetrabajo(tareas, partes, new Date(ahora).toISOString()).filter((i) => todos || s.has(i.sectorId))
  }, [tareas, partes, ahora, todos, mios])
}

export const abiertos = (xs: ItemRetrabajo[]) => xs.filter((i) => i.estado === 'resolviendo' || i.estado === 'falta_cerrar')

/** Aviso al encargado, visible en todas las pestañas. */
export function AvisoRetrabajosEncargado({ onIr }: { onIr: () => void }) {
  const items = abiertos(useRetrabajosEncargado())
  if (items.length === 0) return null
  const parados = items.filter((i) => i.estado === 'resolviendo' && i.origen === 'parada')
  const montaje = parados.filter((i) => esMontajeSector(i.sectorId))
  const lista = (montaje.length ? montaje : parados.length ? parados : items).slice(0, 3)
  return (
    <div className="card no-print" role="alert" style={{
      borderLeft: `6px solid ${parados.length ? 'var(--rojo)' : 'var(--naranja)'}`, marginBottom: 12,
      display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12,
    }}>
      <div style={{ flex: 1, minWidth: 240 }}>
        <div style={{ fontWeight: 800 }}>
          🔧 {parados.length ? `${parados.length} retrabajo(s) en este momento` : `${items.length} retrabajo(s) esperan que los cierres`}
          {montaje.length ? ' · Montaje necesita que organices la solución' : ''}
        </div>
        <div className="meta">
          {lista.map((i) => `${sectorById(i.sectorId)?.nombre ?? i.sectorId}: ${i.modelo}${i.nroSerie ? ` N° ${i.nroSerie}` : ''}${i.comentario ? ` — ${i.comentario}` : ''}`).join(' · ')}
          {items.length > lista.length ? ` · y ${items.length - lista.length} más` : ''}
        </div>
      </div>
      <button className="btn btn-naranja" style={{ fontWeight: 800 }} onClick={onIr}>Ver retrabajos →</button>
    </div>
  )
}

const cuando = (iso: string) => `${fechaCorta(iso)} ${hhmm(iso)}`
const COLOR: Record<ItemRetrabajo['estado'], string> = {
  resolviendo: 'var(--rojo)', falta_cerrar: 'var(--naranja)', enviado: 'var(--estado-fin)', descartado: 'var(--borde)',
}
const ESTADO_TXT: Record<ItemRetrabajo['estado'], string> = {
  resolviendo: 'Resolviendo', falta_cerrar: 'Falta cerrar', enviado: 'Enviado a SGO', descartado: 'No era retrabajo',
}
const ESTADO_CHIP: Record<ItemRetrabajo['estado'], string> = {
  resolviendo: 'e-pausa', falta_cerrar: 'e-pausa', enviado: 'e-finalizado', descartado: 'e-pendiente',
}

export default function RetrabajosEncargado() {
  const items = useRetrabajosEncargado()
  const usuarios = useLiveQuery(() => db.usuarios.toArray(), []) ?? []
  const maquinas = useLiveQuery(() => db.maquinas.toArray(), []) ?? []
  const [abierto, setAbierto] = useState<string | null>(null)
  const [nuevo, setNuevo] = useState(false)
  const [msg, setMsg] = useState('')
  const [verTodos, setVerTodos] = useState(false)

  const nombresDe = (i: ItemRetrabajo): Nombres => ({
    operario: usuarios.find((u) => u.id === i.operarioId)?.nombre ?? i.parte?.datos.operario,
    maquina: maquinas.find((m) => m.id === i.maquinaId)?.nombre ?? i.parte?.datos.maquina,
    sector: sectorById(i.sectorId)?.nombre,
  })
  const resolviendo = items.filter((i) => i.estado === 'resolviendo')
  const falta = items.filter((i) => i.estado === 'falta_cerrar')
  const cerrados = items.filter((i) => i.estado === 'enviado' || i.estado === 'descartado').reverse()
  const elegido = items.find((i) => i.id === abierto)

  const tarjeta = (i: ItemRetrabajo) => {
    const n = nombresDe(i)
    const min = minutosFinales(i, i.carga)
    return (
      <div className="card" key={i.id} style={{ borderLeft: `5px solid ${COLOR[i.estado]}` }}>
        <div className="card-header">
          <div>
            <h3>{i.modelo || n.sector}{i.nroSerie ? ` · N° ${i.nroSerie}` : ''}</h3>
            <div className="meta">{n.sector} · {n.maquina ?? 'sin estación'} · {n.operario ?? 'sin colaborador'} · {cuando(i.detectadoEn)}</div>
            <div style={{ marginTop: 4 }}><strong>{i.titulo}</strong>{i.comentario ? ` — ${i.comentario}` : ''}</div>
            {i.carga.causa && <div className="meta">Causa: <strong>{i.carga.causa}</strong>{i.carga.solucion ? ` · ${i.carga.solucion}` : ''}</div>}
            {i.estado === 'descartado' && <div className="meta">No se mandó a SGO: {i.parte?.datos.motivo_descarte}</div>}
          </div>
          <div style={{ textAlign: 'right' }}>
            <span className={'estado-chip ' + ESTADO_CHIP[i.estado]}>{ESTADO_TXT[i.estado]}</span>
            {min !== undefined && <div className="meta" style={{ marginTop: 4 }}>{fmtDur(min)}</div>}
          </div>
        </div>
        {(i.estado === 'resolviendo' || i.estado === 'falta_cerrar') && (
          <div className="row-actions">
            <button className="btn btn-primary" style={{ flex: 1, minHeight: 48, fontWeight: 800 }} onClick={() => { setMsg(''); setAbierto(i.id) }}>
              {i.estado === 'resolviendo' ? 'Registrar causa y solución' : 'Completar y mandar a SGO'}
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <div className="row-actions" style={{ marginBottom: 12 }}>
        <button className="btn btn-naranja" style={{ minHeight: 48, fontWeight: 800 }} onClick={() => { setMsg(''); setNuevo(true) }}>＋ Registrar un retrabajo que detecté</button>
      </div>
      {msg && <div className="card" style={{ borderLeft: '4px solid var(--estado-fin)' }}><div className="meta" style={{ fontWeight: 700 }}>{msg}</div></div>}

      <div className="section-title">Resolviéndose ahora ({resolviendo.length})</div>
      {resolviendo.length === 0 ? <div className="empty">No hay retrabajos en curso.</div> : resolviendo.map(tarjeta)}
      <div className="section-title">Falta cerrar ({falta.length})</div>
      {falta.length === 0 ? <div className="empty">No hay retrabajos esperando la causa.</div> : falta.map(tarjeta)}
      {cerrados.length > 0 && (
        <>
          <div className="section-title">Cerrados ({cerrados.length})</div>
          {cerrados.slice(0, verTodos ? 200 : 10).map(tarjeta)}
          {cerrados.length > 10 && <button className="btn" onClick={() => setVerTodos((v) => !v)}>{verTodos ? 'Ver menos' : 'Ver más'}</button>}
        </>
      )}

      {elegido && (
        <ModalCierre key={elegido.id} item={elegido} nombres={nombresDe(elegido)} onCerrar={() => setAbierto(null)}
          onHecho={(m) => { setAbierto(null); setMsg(m) }} />
      )}
      {nuevo && <ModalNuevo onCerrar={() => setNuevo(false)} onHecho={(m) => { setNuevo(false); setMsg(m) }} />}
    </>
  )
}

/** Causa, área, solución/comentario y tiempo. Lo usan el cierre y el alta. */
function CamposCarga({ item, carga, set }: {
  item: Pick<ItemRetrabajo, 'sectorId' | 'minutosMedidos' | 'estado'>
  carga: CargaEncargado
  set: (c: CargaEncargado) => void
}) {
  return (
    <>
      <div className="form-grid">
        <div className="field">
          <label>Tipo de causa *</label>
          <select className="select" style={{ width: '100%' }} value={carga.clasificacion} onChange={(e) => set({ ...carga, clasificacion: e.target.value as CargaEncargado['clasificacion'] })}>
            <option value="">Elegir…</option>
            {CLASIFICACIONES_CAUSA_RETRABAJO.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <div className="field">
          <label>Área que lo originó *</label>
          <select className="select" style={{ width: '100%' }} value={carga.areaOrigen} onChange={(e) => set({ ...carga, areaOrigen: e.target.value as CargaEncargado['areaOrigen'] })}>
            <option value="">Elegir…</option>
            {AREAS_ORIGEN_RETRABAJO.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </div>
      </div>
      <div className="field">
        <label>Causa: ¿por qué pasó? *</label>
        <textarea className="input" rows={2} style={{ width: '100%' }} value={carga.causa} onChange={(e) => set({ ...carga, causa: e.target.value })} />
      </div>
      <div className="field">
        <label>{etiquetaSolucion(item.sectorId)} *</label>
        <textarea className="input" rows={2} style={{ width: '100%' }} value={carga.solucion} onChange={(e) => set({ ...carga, solucion: e.target.value })} />
      </div>
      {item.minutosMedidos === undefined && item.estado !== 'resolviendo' && (
        <div className="field">
          <label>Tiempo que llevó resolverlo (minutos) *</label>
          <input className="input" inputMode="numeric" style={{ maxWidth: 160 }} value={carga.minutos} onChange={(e) => set({ ...carga, minutos: e.target.value.replace(/[^0-9]/g, '') })} />
        </div>
      )}
    </>
  )
}

function ModalCierre({ item, nombres, onCerrar, onHecho }: {
  item: ItemRetrabajo; nombres: Nombres; onCerrar: () => void; onHecho: (m: string) => void
}) {
  const { usuario } = useAuth()
  const [carga, setCarga] = useState<CargaEncargado>(item.carga)
  const [descartar, setDescartar] = useState<string | null>(null)
  const [guardando, setGuardando] = useState(false)
  const falta = faltaParaCerrar(item, carga)

  async function guardar(estado: 'abierto' | 'enviado' | 'descartado') {
    if (!usuario || guardando) return
    setGuardando(true)
    const evento = estado === 'enviado' ? eventoDesdeRetrabajo(item, carga, nombres, usuario.usuario) : undefined
    // Primero el expediente: si la tablet se corta en el medio, el retrabajo queda
    // en "Falta cerrar" y no figura como enviado sin haberse mandado.
    if (evento) await guardarEventoSGO(evento)
    await guardarControlCalidad(armarParte(item, carga, nombres, usuario.usuario, { estado, eventoId: evento?.id, motivo: descartar ?? undefined }))
    onHecho(estado === 'enviado' ? `Retrabajo enviado a SGO: ${item.modelo}.`
      : estado === 'descartado' ? 'Quedó como "no era retrabajo". No se mandó a SGO.' : 'Guardado. Cuando esté resuelto, mandalo a SGO.')
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-flex" style={{ maxWidth: 760, width: '96%', maxHeight: '94vh' }}>
        <div className="modal-head">
          <div style={{ fontWeight: 900, fontSize: '1.1rem' }}>Retrabajo · {item.modelo}{item.nroSerie ? ` · N° ${item.nroSerie}` : ''}</div>
          <div className="meta">{nombres.sector} · {nombres.maquina ?? 'sin estación'} · {nombres.operario ?? 'sin colaborador'} · {cuando(item.detectadoEn)}</div>
        </div>
        <div className="modal-cuerpo">
          <div className="card">
            <div><strong>{item.titulo}</strong>{item.comentario ? ` — ${item.comentario}` : ''}</div>
            <div className="meta" style={{ marginTop: 4 }}>
              {item.estado === 'resolviendo'
                ? `Todavía lo están resolviendo${item.minutosMedidos !== undefined ? ` (van ${fmtDur(item.minutosMedidos)})` : ''}. Podés cargar la causa y guardarla.`
                : item.minutosMedidos !== undefined ? `Tiempo medido en la tablet: ${fmtDur(item.minutosMedidos)}` : 'La tablet no midió el tiempo de este caso.'}
            </div>
          </div>
          {descartar === null ? <CamposCarga item={item} carga={carga} set={setCarga} /> : (
            <div className="field">
              <label>¿Por qué no es un retrabajo? *</label>
              <textarea className="input" rows={2} autoFocus style={{ width: '100%' }} value={descartar} onChange={(e) => setDescartar(e.target.value)} />
            </div>
          )}
        </div>
        <div className="modal-pie">
          {descartar === null ? (
            <>
              {falta.length > 0 && <div className="meta" style={{ marginBottom: 6 }}>Para mandarlo a SGO falta: {falta.join(', ')}.</div>}
              <div className="row-actions">
                <button className="btn" style={{ minHeight: 48 }} disabled={guardando} onClick={onCerrar}>Volver</button>
                <button className="btn" style={{ minHeight: 48 }} disabled={guardando} onClick={() => setDescartar('')}>No es un retrabajo</button>
                {falta.length > 0
                  ? <button className="btn btn-primary" style={{ flex: 1, minHeight: 48, fontWeight: 900 }} disabled={guardando} onClick={() => void guardar('abierto')}>Guardar y seguir después</button>
                  : <button className="btn btn-verde" style={{ flex: 1, minHeight: 48, fontWeight: 900 }} disabled={guardando} onClick={() => void guardar('enviado')}>Cerrar y mandar a SGO</button>}
              </div>
            </>
          ) : (
            <div className="row-actions">
              <button className="btn" style={{ minHeight: 48 }} disabled={guardando} onClick={() => setDescartar(null)}>Volver</button>
              <button className="btn btn-naranja" style={{ flex: 1, minHeight: 48, fontWeight: 900 }} disabled={guardando || !descartar.trim()} onClick={() => void guardar('descartado')}>Descartar (no va a SGO)</button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

/** Checklist de retrabajo: lo que detectó el encargado. */
export function ModalNuevo({ onCerrar, onHecho }: { onCerrar: () => void; onHecho: (m: string) => void }) {
  const { usuario } = useAuth()
  const tareas = useLiveQuery(() => db.tareas.toArray(), []) ?? []
  const usuarios = useLiveQuery(() => db.usuarios.toArray(), []) ?? []
  const maquinas = useLiveQuery(() => db.maquinas.toArray(), []) ?? []
  const todos = esSuperAdmin(usuario) || usuario?.rol === 'planificador'
  const sectores = SECTORES.filter((s) => SECTORES_CON_RETRABAJO.includes(s.id) && (todos || (usuario?.sectores ?? []).includes(s.id)))
  const unico: SectorId | '' = sectores.length === 1 ? sectores[0].id : ''
  const [sectorId, setSectorId] = useState<SectorId | ''>(unico)
  const [buscar, setBuscar] = useState('')
  const [tarea, setTarea] = useState<Tarea>()
  const [modelo, setModelo] = useState('')
  const [maquinaId, setMaquinaId] = useState('')
  const [operarioId, setOperarioId] = useState('')
  const [comentario, setComentario] = useState('')
  const [carga, setCarga] = useState<CargaEncargado>({ ...CARGA_VACIA, areaOrigen: unico ? areaPorDefecto(unico) : '' })
  const [guardando, setGuardando] = useState(false)

  const piezas = useMemo(() => {
    const q = buscar.trim().toLowerCase()
    const desde = Date.now() - 45 * 86400000
    return tareas
      .filter((t) => t.sectorId === sectorId && t.tipo !== 'reparacion' && !!t.inicioReal)
      .filter((t) => t.estado !== 'finalizada' || Date.parse(t.finReal ?? '') >= desde)
      .filter((t) => !q || `${t.modelo} ${t.nroTransformador ?? ''} ${t.datosBobinado?.codigoBobina ?? ''}`.toLowerCase().includes(q))
      .sort((a, b) => Date.parse(b.finReal ?? b.inicioReal!) - Date.parse(a.finReal ?? a.inicioReal!))
      .slice(0, 80)
  }, [tareas, sectorId, buscar])
  const operarios = sectorId ? operariosParaSector(sectorId, usuarios) : []
  const suyo = usuarios.find((u) => u.id === operarioId)
  const estaciones = sectorId ? maquinas.filter((m) => (m.activo || m.id === maquinaId) && maquinaSirveSector(m, sectorId)) : []

  function elegirSector(s: SectorId | '') {
    setSectorId(s); setTarea(undefined); setMaquinaId(''); setOperarioId('')
    setCarga((c) => ({ ...c, areaOrigen: s ? areaPorDefecto(s) : '' }))
  }
  function elegirPieza(id: string) {
    const t = piezas.find((x) => x.id === id)
    setTarea(t)
    if (t) { setMaquinaId(t.maquinaId); setOperarioId(t.operarioId ?? '') }
  }

  const basicos = !!sectorId && !!(tarea || modelo.trim()) && !!maquinaId && !!operarioId && !!comentario.trim()
  const base = { sectorId: (sectorId || 'bob_dist_at') as SectorId, estado: 'falta_cerrar' as const, minutosMedidos: undefined }
  const falta = faltaParaCerrar(base, carga)

  async function guardar(enviar: boolean) {
    if (!usuario || !sectorId || !basicos || guardando) return
    setGuardando(true)
    const item = nuevoItemEncargado({ sectorId, tarea, modelo, maquinaId, operarioId, comentario })
    const nombres: Nombres = {
      operario: suyo?.nombre, maquina: maquinas.find((m) => m.id === maquinaId)?.nombre, sector: sectorById(sectorId)?.nombre,
    }
    const evento = enviar ? eventoDesdeRetrabajo(item, carga, nombres, usuario.usuario) : undefined
    if (evento) await guardarEventoSGO(evento)
    await guardarControlCalidad(armarParte(item, carga, nombres, usuario.usuario, { estado: enviar ? 'enviado' : 'abierto', eventoId: evento?.id }))
    onHecho(enviar ? `Retrabajo registrado y enviado a SGO: ${item.modelo}.` : 'Retrabajo guardado en "Falta cerrar". Cuando esté resuelto, completalo y mandalo a SGO.')
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-flex" style={{ maxWidth: 760, width: '96%', maxHeight: '94vh' }}>
        <div className="modal-head"><div style={{ fontWeight: 900, fontSize: '1.1rem' }}>Registrar retrabajo</div></div>
        <div className="modal-cuerpo">
          <div className="form-grid">
            <div className="field">
              <label>Sector *</label>
              <select className="select" style={{ width: '100%' }} value={sectorId} onChange={(e) => elegirSector(e.target.value as SectorId | '')}>
                <option value="">Elegir…</option>
                {sectores.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Buscar pieza</label>
              <input className="input" value={buscar} disabled={!sectorId} onChange={(e) => setBuscar(e.target.value)} placeholder="modelo, N° o código de bobina" />
            </div>
          </div>
          <div className="field">
            <label>Pieza *</label>
            <select className="select" style={{ width: '100%' }} disabled={!sectorId} value={tarea?.id ?? ''} onChange={(e) => elegirPieza(e.target.value)}>
              <option value="">No está en la lista: la escribo abajo</option>
              {tarea && !piezas.some((t) => t.id === tarea.id) && <option value={tarea.id}>{tarea.modelo}</option>}
              {piezas.map((t) => <option key={t.id} value={t.id}>{t.modelo}{t.nroTransformador ? ` · N° ${t.nroTransformador}` : ''} · {t.estado === 'finalizada' ? `terminada ${fechaCorta(t.finReal!)}` : 'en curso'} · {usuarios.find((u) => u.id === t.operarioId)?.nombre ?? 's/colab.'}</option>)}
            </select>
            {!tarea && <input className="input" style={{ width: '100%', marginTop: 6 }} disabled={!sectorId} value={modelo} onChange={(e) => setModelo(e.target.value)} placeholder="Modelo o descripción de la pieza" />}
          </div>
          <div className="form-grid">
            <div className="field">
              <label>Máquina / estación *</label>
              <select className="select" style={{ width: '100%' }} disabled={!sectorId} value={maquinaId} onChange={(e) => setMaquinaId(e.target.value)}>
                <option value="">Elegir…</option>
                {estaciones.map((m) => <option key={m.id} value={m.id}>{m.nombre}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Operario *</label>
              <select className="select" style={{ width: '100%' }} disabled={!sectorId} value={operarioId} onChange={(e) => setOperarioId(e.target.value)}>
                <option value="">Elegir…</option>
                {suyo && !operarios.some((u) => u.id === suyo.id) && <option value={suyo.id}>{suyo.nombre}</option>}
                {operarios.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
              </select>
            </div>
          </div>
          <div className="field">
            <label>¿Qué encontraste? *</label>
            <textarea className="input" rows={2} style={{ width: '100%' }} value={comentario} onChange={(e) => setComentario(e.target.value)} />
          </div>
          <CamposCarga item={base} carga={carga} set={setCarga} />
        </div>
        <div className="modal-pie">
          {(!basicos || falta.length > 0) && (
            <div className="meta" style={{ marginBottom: 6 }}>
              {!basicos ? 'Completá sector, pieza, máquina, operario y qué encontraste.' : `Para mandarlo a SGO falta: ${falta.join(', ')}. Podés guardarlo y completarlo después.`}
            </div>
          )}
          <div className="row-actions">
            <button className="btn" style={{ minHeight: 48 }} disabled={guardando} onClick={onCerrar}>Cancelar</button>
            {falta.length > 0
              ? <button className="btn btn-primary" style={{ flex: 1, minHeight: 48, fontWeight: 900 }} disabled={!basicos || guardando} onClick={() => void guardar(false)}>Guardar y completar después</button>
              : <button className="btn btn-verde" style={{ flex: 1, minHeight: 48, fontWeight: 900 }} disabled={!basicos || guardando} onClick={() => void guardar(true)}>Guardar y mandar a SGO</button>}
          </div>
        </div>
      </div>
    </div>
  )
}
