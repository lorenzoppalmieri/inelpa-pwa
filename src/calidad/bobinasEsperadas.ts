import type { Tarea } from '../types'

/**
 * Cuántas tarjetas de bobina se esperan de una tarea.
 *
 * En producción las tareas todavía no llevan cantidad (llega con la integración
 * SAP, v2.55): se espera una por tarea, y el operario puede cargar más desde el
 * mismo recuadro si hizo varias bobinas. Cuando SAP pase a producción, este
 * archivo se reemplaza por `cantidadTarea` de lib/saldoOF.
 */
export function cantidadTarea(_t: Pick<Tarea, 'id'>): number {
  return 1
}
