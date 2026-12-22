import type { Tarea } from '../../types'
import { paretoDemoras, type VentanaKPI } from '../../lib/kpi'
import { fmtDur } from '../../lib/time'
import { Pareto } from '../ui/Graficos'

// v2.35: con `ventana`, cada demora aporta solo los minutos que cayeron dentro del período.
export default function ParetoDemoras({ tareas, ventana }: { tareas: Tarea[]; ventana?: VentanaKPI }) {
  const items = paretoDemoras(tareas, ventana)
  if (items.length === 0) return <div className="empty">Sin paradas registradas.</div>
  return <Pareto items={items.map((it) => ({
    id: it.causa, label: it.label, valor: it.minutos, pct: it.pct, texto: fmtDur(it.minutos), detalle: `${it.eventos} evento(s)`,
  }))} />
}
