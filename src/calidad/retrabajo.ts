import type { SectorId, Tarea } from '../types'
import { isoWeek, fechaCorta } from '../lib/time'

// ============================================================
// v2.82 — RETRABAJO INDICADO POR EL ENCARGADO.
//
// El encargado de cualquier área productiva, al revisar una planilla o al
// recibir un semielaborado de otra área, puede mandar la pieza a retrabajo:
//   1. Se crea una tarea de REPARACIÓN para quien la fabricó (mismo sector,
//      colaborador y estación; el encargado los puede cambiar). Le aparece en
//      la tablet como cualquier tarea, arriba de todo (prioridad 1).
//   2. Se abre el retrabajo en SGO (si la pieza ya tenía uno abierto, se usa
//      ese: no se duplica).
//   3. Si vino de una planilla, la planilla queda marcada con el retrabajo.
//
// La tarea ORIGINAL no se toca: el encargado no tiene permiso para editar
// tareas de fabricación (RLS) y además el registro de lo que pasó tiene que
// quedar como pasó.
//
// Este archivo es puro (se testea solo). La parte que escribe está en
// crearRetrabajo.ts.
// ============================================================

export interface AsignacionRetrabajo {
  operarioId?: string
  maquinaId: string
  /** Tiempo estimado para el Gantt (minutos). */
  estandarMin: number
}

/** Motivo sugerido a partir de los "No" de una planilla. */
export function motivoDesdeNoItems(noItems: { cod: string; texto: string; obs?: string }[]): string {
  if (!noItems.length) return ''
  return noItems.map((n) => `${n.cod} ${n.texto}${n.obs ? ` (${n.obs})` : ''}`).join('; ')
}

export function armarTareaRetrabajo(
  origen: Tarea,
  motivo: string,
  asig: AsignacionRetrabajo,
  indicadoPor: string,
  nombreFabrico: string | undefined,
  ahora: Date = new Date(),
): Tarea {
  const iso = ahora.toISOString()
  const ref = [
    `Pieza original: ${origen.modelo}`,
    origen.nroTransformador ? `N° ${origen.nroTransformador}` : '',
    origen.finReal ? `terminada ${fechaCorta(origen.finReal)}` : '',
    nombreFabrico ? `por ${nombreFabrico}` : '',
  ].filter(Boolean).join(' · ')
  return {
    id: crypto.randomUUID(),
    tipo: 'reparacion',
    sectorId: origen.sectorId,
    maquinaId: asig.maquinaId,
    operarioId: asig.operarioId || undefined,
    // En las reparaciones el título que ve el operario es `modelo`: va lo que
    // hay que corregir (igual que una reparación cargada a mano).
    modelo: `Retrabajo: ${motivo.trim()}`,
    nroTransformador: origen.nroTransformador,
    cliente: origen.cliente,
    semana: isoWeek(ahora),
    semanaObjetivo: isoWeek(ahora),
    prioridad: 1,
    estado: 'pendiente',
    tiempoEstandarMin: Math.max(1, Math.round(asig.estandarMin) || 1),
    inicioPlanificado: iso,
    creada: iso,
    paradas: [],
    notas: `${ref}. Retrabajo indicado por ${indicadoPor}.`,
  }
}

/** Sectores productivos donde un encargado puede indicar retrabajo. */
export const SECTORES_CON_RETRABAJO: SectorId[] = [
  'corte_conformado', 'soldadura_dist', 'soldadura_rural', 'lavado_pintura',
  'bob_dist_at', 'bob_dist_bt', 'bob_rural_at', 'bob_rural_bt',
  'montaje_pa_dist', 'montaje_po_dist', 'montaje_pa_rural', 'montaje_po_rural',
]
