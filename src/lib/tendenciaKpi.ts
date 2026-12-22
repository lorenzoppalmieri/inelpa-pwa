import type { Tarea } from '../types'
import { esReparacion } from '../types'
import { calcularOEE, trabajoEnVentana, type VentanaKPI } from './kpi'

// ============================================================
// v2.87 — EVOLUCIÓN DE LOS KPIs DENTRO DEL PERÍODO (para los gráficos).
//
// No hay ninguna cuenta nueva: cada punto es `calcularOEE` aplicado a un pedazo
// del período elegido. Así el gráfico no puede contradecir al número grande.
// Los tramos: por día (hasta ~2 semanas), por semana (hasta ~4 meses) o por mes.
// ============================================================

export type Paso = 'dia' | 'semana' | 'mes'
export interface Tramo { desde: string; hasta: string; label: string }
export interface PuntoKpi extends Tramo {
  /** null = no se terminó ni trabajó nada en ese tramo (no es un 0%). */
  oee: number | null
  /** Tareas terminadas en el tramo (sin reparaciones). */
  terminadas: number
}

const DIA = 86400000
const dm = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`

export function pasoPara(v: VentanaKPI): Paso {
  const dias = (Date.parse(v.hasta) - Date.parse(v.desde)) / DIA
  return dias <= 16 ? 'dia' : dias <= 125 ? 'semana' : 'mes'
}

/** Parte el período en tramos, sin pasarse de hoy. La semana arranca el lunes. */
export function partirVentana(v: VentanaKPI, ahora: Date = new Date()): Tramo[] {
  const paso = pasoPara(v)
  const fin = new Date(Math.min(Date.parse(v.hasta), ahora.getTime()))
  const out: Tramo[] = []
  let ini = new Date(v.desde)
  let guarda = 0
  while (ini < fin && guarda++ < 400) {
    const sig = new Date(ini)
    sig.setHours(0, 0, 0, 0)
    if (paso === 'dia') sig.setDate(sig.getDate() + 1)
    else if (paso === 'semana') sig.setDate(sig.getDate() + (8 - (sig.getDay() || 7)))
    else sig.setMonth(sig.getMonth() + 1, 1)
    const hasta = sig < fin ? sig : fin
    out.push({
      desde: ini.toISOString(), hasta: hasta.toISOString(),
      label: paso === 'mes' ? ini.toLocaleDateString('es-AR', { month: 'short' }).replace('.', '') : dm(ini),
    })
    ini = sig
  }
  return out
}

export function tendenciaKpi(tareas: Tarea[], v: VentanaKPI, ahora: Date = new Date()): PuntoKpi[] {
  const fin = tareas.filter((t) => t.estado === 'finalizada' && t.inicioReal && t.finReal && !esReparacion(t))
  return partirVentana(v, ahora).map((tr) => {
    const suyas = fin.filter((t) => trabajoEnVentana(t, tr))
    const a = Date.parse(tr.desde), b = Date.parse(tr.hasta)
    return {
      ...tr,
      oee: suyas.length ? calcularOEE(suyas, tr).oee : null,
      terminadas: fin.filter((t) => { const f = Date.parse(t.finReal!); return f >= a && f < b }).length,
    }
  }).filter((p) => p.oee !== null || p.terminadas > 0)
}
