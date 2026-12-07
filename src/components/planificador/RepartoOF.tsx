import { useMemo, useState } from 'react'
import type { OrdenProduccion, Tarea } from '../../types'
import { sectorById } from '../../types'
import { SIN_PADRE, gruposReparto, type GrupoReparto, type ItemReparto } from '../../lib/arbolOF'
import { fechaCorta } from '../../lib/time'
import { sufijoUnidad } from '../../lib/materiales'

// ============================================================
// v2.69 — REPARTIR OF DE SAP POR TRANSFORMADOR (Planificación > Asignar tareas)
//
// La planificadora tilda la OF del transformador (la PADRE que lanzó el MRP) y
// ve debajo todas sus OF HIJAS: bobinas, parte activa, cuba... Con "Asignar"
// la OF se carga en el formulario de abajo, con el sector ya sugerido y la
// cantidad pendiente. Lo que queda repartido deja de verse, y cuando la padre
// y todas sus hijas están repartidas, el transformador sale de la lista.
//
// La lógica (qué es padre, qué falta repartir) vive en lib/arbolOF y usa el
// mismo saldo que el formulario. Las OF cargadas a mano no aparecen acá: se
// siguen asignando desde el desplegable del formulario, como siempre.
// ============================================================
export default function RepartoOF({ ordenes, tareas, seleccionadaId, onElegir }: {
  ordenes: OrdenProduccion[]
  tareas: Tarea[]
  seleccionadaId?: string
  onElegir: (ordenId: string, pendiente: number) => void
}) {
  const [tildadas, setTildadas] = useState<Set<string>>(() => new Set())
  const [buscar, setBuscar] = useState('')
  const [verRepartidas, setVerRepartidas] = useState(false)

  const grupos = useMemo(() => gruposReparto(ordenes, tareas), [ordenes, tareas])
  const visibles = useMemo(() => {
    const q = buscar.trim().toLowerCase()
    const coincide = (o: OrdenProduccion) => `${o.nroOrden} ${o.modelo} ${o.itemCode ?? ''}`.toLowerCase().includes(q)
    return grupos
      .filter((g) => verRepartidas || g.pendientes > 0)
      .filter((g) => !q || (g.padre && coincide(g.padre)) || g.items.some((i) => coincide(i.orden)))
  }, [grupos, buscar, verRepartidas])
  const porRepartir = grupos.filter((g) => g.id !== SIN_PADRE && g.pendientes > 0).length

  if (grupos.length === 0) return null

  const alternar = (id: string) => setTildadas((prev) => {
    const s = new Set(prev)
    if (s.has(id)) s.delete(id); else s.add(id)
    return s
  })

  return (
    <div className="card reparto-of" style={{ marginBottom: 14 }}>
      <div className="section-title" style={{ marginTop: 0 }}>
        📋 Repartir OF de SAP {porRepartir > 0 && <span className="meta">· {porRepartir} transformador(es) con trabajo por repartir</span>}
      </div>
      <div className="meta" style={{ marginBottom: 10 }}>
        Tildá la OF del transformador para ver sus OF hijas. Con <strong>Asignar</strong> se carga en el formulario de abajo. Lo que ya está repartido deja de aparecer.
      </div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <input className="input" value={buscar} onChange={(e) => setBuscar(e.target.value)}
          placeholder="🔍 Buscar OF, modelo o código…" style={{ maxWidth: 320 }} />
        <label className="check-inline">
          <input type="checkbox" checked={verRepartidas} onChange={(e) => setVerRepartidas(e.target.checked)} />
          <span>Mostrar también lo ya repartido</span>
        </label>
      </div>

      {visibles.length === 0 && <div className="empty">{buscar ? `Nada coincide con "${buscar}".` : 'No hay OF de SAP pendientes de repartir.'}</div>}

      {visibles.map((g) => (
        <Grupo key={g.id} g={g} abierto={tildadas.has(g.id)} onAlternar={() => alternar(g.id)}
          verRepartidas={verRepartidas} seleccionadaId={seleccionadaId} onElegir={onElegir} />
      ))}
    </div>
  )
}

function Grupo({ g, abierto, onAlternar, verRepartidas, seleccionadaId, onElegir }: {
  g: GrupoReparto
  abierto: boolean
  onAlternar: () => void
  verRepartidas: boolean
  seleccionadaId?: string
  onElegir: (ordenId: string, pendiente: number) => void
}) {
  const items = verRepartidas ? g.items : g.items.filter((i) => i.pendiente > 0)
  const completo = g.pendientes === 0
  return (
    <div className={'reparto-grupo' + (abierto ? ' abierto' : '')}>
      <label className="reparto-padre">
        <input type="checkbox" checked={abierto} onChange={onAlternar} />
        <span className="reparto-padre-txt">
          {g.padre
            ? <><strong>OF {g.padre.nroOrden}</strong> · {g.padre.modelo}{g.padre.fechaEntrega ? <span className="meta"> · entrega {fechaCorta(g.padre.fechaEntrega)}</span> : null}</>
            : <><strong>Semielaborados sin OF padre</strong> <span className="meta">· para stock o compartidos entre varias OF</span></>}
        </span>
        <span className={'prep-chip' + (completo ? ' entregado' : ' hoy')}>
          {completo ? '✓ Repartida' : `${g.pendientes} de ${g.items.length} por repartir`}
        </span>
      </label>
      {abierto && (
        <div className="reparto-items">
          {items.map((i) => <Fila key={i.orden.id} i={i} seleccionada={i.orden.id === seleccionadaId} onElegir={onElegir} />)}
          {items.length === 0 && <div className="meta" style={{ padding: '6px 0' }}>Todo repartido.</div>}
        </div>
      )}
    </div>
  )
}

function Fila({ i, seleccionada, onElegir }: { i: ItemReparto; seleccionada: boolean; onElegir: (ordenId: string, pendiente: number) => void }) {
  const o = i.orden
  const uom = sufijoUnidad(o.sapUom) // v2.74: kg / m
  return (
    <div className={'reparto-item' + (seleccionada ? ' seleccionada' : '')} style={{ paddingLeft: 10 + Math.max(0, i.nivel - 1) * 18 }}>
      <div style={{ minWidth: 0 }}>
        <div><strong>OF {o.nroOrden}</strong> · {i.nivel === 0 ? '🏭 ' : ''}{o.modelo}</div>
        <div className="meta">
          {o.itemCode} · {i.sectorSugerido ? sectorById(i.sectorSugerido).nombre : <em>sector a elegir</em>}
        </div>
      </div>
      <div className="reparto-saldo">
        {i.pendiente > 0
          ? <>Pendiente <strong>{i.pendiente}{uom}</strong> de {i.total}{uom}{i.asignado > 0 && <div className="meta">{i.asignado}{uom} ya asignado</div>}</>
          : <span style={{ color: 'var(--estado-fin)' }}>✓ Repartida</span>}
      </div>
      <button className="btn btn-primary" disabled={i.pendiente === 0} onClick={() => onElegir(o.id, i.pendiente)}>
        Asignar ›
      </button>
    </div>
  )
}
