import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { useAuth } from '../auth/AuthContext'
import { sectorById, operariosParaSector, maquinaSirveSector, type Tarea } from '../types'
import { fechaCorta, hhmm } from '../lib/time'
import { crearRetrabajo } from './crearRetrabajo'
import type { ControlCalidad } from './controles'

// ============================================================
// v2.82 — "RETRABAJO": el encargado manda una pieza terminada a corregir.
// Por defecto va al mismo colaborador, sector y estación que la fabricaron
// (aunque sea de otra área); se puede cambiar antes de confirmar.
// ============================================================

export default function ModalRetrabajo({ origen, control, motivoInicial = '', onCerrar, onHecho }: {
  origen: Tarea
  control?: ControlCalidad
  motivoInicial?: string
  onCerrar: () => void
  onHecho: (msg: string) => void
}) {
  const { usuario } = useAuth()
  const usuarios = useLiveQuery(() => db.usuarios.toArray(), []) ?? []
  const maquinas = useLiveQuery(() => db.maquinas.toArray(), []) ?? []
  const [motivo, setMotivo] = useState(motivoInicial)
  const [operarioId, setOperarioId] = useState(origen.operarioId ?? '')
  const [maquinaId, setMaquinaId] = useState(origen.maquinaId)
  const [minutos, setMinutos] = useState('60')
  const [guardando, setGuardando] = useState(false)

  const sector = sectorById(origen.sectorId)
  const operarios = useMemo(() => {
    const lista = operariosParaSector(origen.sectorId, usuarios)
    const fabrico = usuarios.find((u) => u.id === origen.operarioId)
    return fabrico && !lista.some((u) => u.id === fabrico.id) ? [fabrico, ...lista] : lista
  }, [usuarios, origen.sectorId, origen.operarioId])
  const estaciones = useMemo(
    () => maquinas.filter((m) => (m.activo || m.id === origen.maquinaId) && maquinaSirveSector(m, origen.sectorId)),
    [maquinas, origen.sectorId, origen.maquinaId],
  )
  const nombreFabrico = usuarios.find((u) => u.id === origen.operarioId)?.nombre

  const min = Number(minutos)
  const listo = motivo.trim().length > 0 && !!maquinaId && Number.isFinite(min) && min > 0

  async function confirmar() {
    if (!listo || !usuario) return
    setGuardando(true)
    // Dónde se detectó: si la pieza es de un sector del encargado, ahí; si la
    // recibió de otra área, en la suya.
    const misSectores = usuario.sectores ?? []
    const deteccion = misSectores.includes(origen.sectorId) ? origen.sectorId : misSectores[0]
    await crearRetrabajo({
      origen, motivo, control, usuario: usuario.usuario, sectorDeteccion: deteccion,
      asignacion: { operarioId: operarioId || undefined, maquinaId, estandarMin: min },
    })
    setGuardando(false)
    const quien = usuarios.find((u) => u.id === operarioId)?.nombre ?? 'sin colaborador'
    onHecho(`Retrabajo creado para ${quien} en ${sector?.nombre ?? origen.sectorId}. Ya le aparece en la tablet y quedó registrado en SGO.`)
  }

  return (
    <div className="modal-overlay">
      <div className="modal modal-flex" style={{ maxWidth: 640, width: '96%' }}>
        <div className="modal-head">
          <div style={{ fontWeight: 900, fontSize: '1.1rem' }}>🔧 Mandar a retrabajo</div>
          <div className="meta" style={{ marginTop: 4 }}>
            <strong>{origen.modelo}</strong>{origen.nroTransformador ? ` · N° ${origen.nroTransformador}` : ''}
            {' · '}{sector?.nombre ?? origen.sectorId}
            {origen.finReal ? ` · terminada ${fechaCorta(origen.finReal)} ${hhmm(origen.finReal)}` : ''}
            {nombreFabrico ? ` · la hizo ${nombreFabrico}` : ''}
          </div>
        </div>
        <div className="modal-cuerpo">
          <div className="field">
            <label>¿Qué hay que corregir? *</label>
            <textarea className="input" rows={3} autoFocus value={motivo} onChange={(e) => setMotivo(e.target.value)}
              placeholder="ej. costura de la tapa con poros, rehacer soldadura" style={{ width: '100%', resize: 'vertical' }} />
          </div>
          <div className="form-grid">
            <div className="field">
              <label>Colaborador</label>
              <select className="select" value={operarioId} onChange={(e) => setOperarioId(e.target.value)}>
                <option value="">— sin asignar —</option>
                {operarios.map((u) => <option key={u.id} value={u.id}>{u.nombre}{u.id === origen.operarioId ? ' (la fabricó)' : ''}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Estación *</label>
              <select className="select" value={maquinaId} onChange={(e) => setMaquinaId(e.target.value)}>
                {estaciones.map((m) => <option key={m.id} value={m.id}>{m.nombre}{m.id === origen.maquinaId ? ' (donde se hizo)' : ''}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Tiempo estimado (min)</label>
              <input className="input" inputMode="numeric" value={minutos} onChange={(e) => setMinutos(e.target.value.replace(/[^0-9]/g, ''))} />
            </div>
          </div>
          <div className="meta" style={{ marginTop: 8 }}>
            Se crea una tarea de retrabajo (reparación) con prioridad 1 en {sector?.nombre ?? 'el sector'} y se abre el retrabajo en SGO.
            La tarea original no se modifica.
          </div>
        </div>
        <div className="modal-pie">
          <div className="row-actions">
            <button className="btn" style={{ flex: 1, minHeight: 48 }} onClick={onCerrar} disabled={guardando}>Cancelar</button>
            <button className="btn btn-naranja" style={{ flex: 2, minHeight: 48, fontWeight: 900 }} disabled={!listo || guardando} onClick={() => void confirmar()}>
              {guardando ? 'Creando…' : 'Crear retrabajo'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
