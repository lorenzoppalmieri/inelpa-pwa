import type { Tarea } from '../types'
import { db } from '../db/dexie'
import { guardarControlCalidad, guardarTarea } from '../sync/syncEngine'
import { armarTareaRetrabajo, type AsignacionRetrabajo } from './retrabajo'
import { armarParte, nuevoItemEncargado, type ItemRetrabajo } from './circuitoRetrabajo'
import type { ControlCalidad } from './controles'

/** ¿Sale de los puntos en No de una planilla? Eso lo resuelve el encargado, sin SGO. */
export const esPorNoDePlanilla = (c?: Pick<ControlCalidad, 'itemsNo'>): boolean => !!c && c.itemsNo > 0

/**
 * El encargado manda una pieza a corregir: crea la tarea de reparación para
 * quien la fabricó (offline-first, como cualquier cambio).
 *
 * v2.91 — A SGO ya no va nada desde acá:
 *  - si es por un No de la planilla del operario, lo verifica el encargado y
 *    termina ahí;
 *  - si lo detectó el encargado, queda en Calidad › Retrabajos. Cuando la tarea
 *    de corrección se finaliza, el encargado carga la causa y lo manda completo.
 */
export async function crearRetrabajo(p: {
  origen: Tarea
  motivo: string
  asignacion: AsignacionRetrabajo
  usuario: string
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
  if (!esPorNoDePlanilla(p.control)) {
    const item: ItemRetrabajo = {
      ...nuevoItemEncargado({
        sectorId: p.origen.sectorId, tarea: p.origen, maquinaId: p.origen.maquinaId, operarioId: p.origen.operarioId, comentario: motivo,
      }),
      origen: 'tarea',
    }
    const maquina = (await db.maquinas.get(p.origen.maquinaId))?.nombre
    const parte = armarParte(item, item.carga, { operario: fabrico, maquina }, p.usuario, { estado: 'abierto' })
    await guardarControlCalidad({ ...parte, datos: { ...parte.datos, tarea_rep: tarea.id } })
  }
  return tarea
}
