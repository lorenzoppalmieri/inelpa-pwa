import type { SectorId, Tarea } from '../types'
import { db } from '../db/dexie'
import { guardarControlCalidad, guardarTarea } from '../sync/syncEngine'
import { noConformidadDesdeRetrabajoEncargado } from '../sgo/integraciones'
import { armarTareaRetrabajo, type AsignacionRetrabajo } from './retrabajo'
import type { ControlCalidad } from './controles'

/**
 * v2.82 — Crea el retrabajo (tarea de reparación + SGO + marca en la planilla).
 * Todo offline-first: va a la cola de sincronización como cualquier cambio.
 */
export async function crearRetrabajo(p: {
  origen: Tarea
  motivo: string
  asignacion: AsignacionRetrabajo
  usuario: string
  /** Sector del encargado que lo detectó (para SGO: "detectado en"). */
  sectorDeteccion?: SectorId
  control?: ControlCalidad
}): Promise<Tarea> {
  const motivo = p.motivo.trim()
  const fabrico = p.origen.operarioId ? (await db.usuarios.get(p.origen.operarioId))?.nombre : undefined
  const tarea = armarTareaRetrabajo(p.origen, motivo, p.asignacion, p.usuario, fabrico)
  await guardarTarea(tarea)
  if (p.control) {
    const ahora = new Date().toISOString()
    await guardarControlCalidad({
      ...p.control,
      retrabajoTareaId: tarea.id, retrabajoPor: p.usuario, retrabajoEn: ahora, retrabajoMotivo: motivo,
      actualizado: ahora,
    })
  }
  // Si el operario ya la había marcado con defecto, el expediente de SGO ya se
  // abrió en ese momento. El encargado no puede LEER los eventos de SGO (RLS:
  // solo SGO y planificación), así que no podría ver que ya existe: se evita
  // el duplicado acá.
  if (p.origen.calidadOk !== false) {
    void noConformidadDesdeRetrabajoEncargado(p.origen, motivo, p.usuario, p.sectorDeteccion)
  }
  return tarea
}
