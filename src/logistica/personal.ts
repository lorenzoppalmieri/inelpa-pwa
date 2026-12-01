// ============================================================
// EQUIPO DE LOGÍSTICA EDITABLE (v2.71)
//
// Antes el equipo del pañol era una lista fija en el código
// (RESPONSABLES_LOGISTICA): sumar o sacar a alguien pedía una versión nueva.
// Ahora vive en la tabla `logistica_personal` y lo administra Lorenzo desde la
// pestaña de Tareas logísticas.
//
// Reglas:
//   · Nadie se BORRA: sacar a alguien = darlo de baja (activo = false). Sus
//     tareas viejas siguen contando en los reportes; si se lo borrara, su
//     historia desaparecería de los gráficos por operario.
//   · Las tareas guardan el NOMBRE (texto), no un id. Por eso el nombre de una
//     persona no se edita: renombrarla partiría su historial en dos.
//   · Si la tabla todavía no existe o está vacía (SQL sin correr), se usa la
//     lista fija de siempre: la app no se queda sin equipo.
//
// Son nombres para asignar tareas, NO cuentas de login.
// ============================================================
import { RESPONSABLES_LOGISTICA } from '../types'

export interface PersonalLogistica {
  id: string                 // determinístico: 'logistica:<nombre normalizado>'
  origen: 'logistica'        // por si mañana se suma el equipo de despacho
  nombre: string
  activo: boolean
  orden?: number
  creadoEn: string
  actualizadoEn: string
  actualizadoPor?: string
}

export interface PersonalLogisticaRow {
  id: string
  origen: string
  nombre: string
  activo: boolean
  orden: number | null
  creado_en: string
  actualizado_en: string
  actualizado_por: string | null
}

export function personalFromRow(r: PersonalLogisticaRow): PersonalLogistica {
  return {
    id: r.id, origen: 'logistica', nombre: r.nombre, activo: r.activo,
    orden: r.orden ?? undefined, creadoEn: r.creado_en,
    actualizadoEn: r.actualizado_en, actualizadoPor: r.actualizado_por ?? undefined,
  }
}

export function personalToRow(p: PersonalLogistica): PersonalLogisticaRow {
  return {
    id: p.id, origen: p.origen, nombre: p.nombre, activo: p.activo,
    orden: p.orden ?? null, creado_en: p.creadoEn,
    actualizado_en: p.actualizadoEn, actualizado_por: p.actualizadoPor ?? null,
  }
}

/** Nombre normalizado para comparar ("Nicolás " = "nicolas"). */
export function normalizarNombre(nombre: string): string {
  return nombre.normalize('NFKD').replace(/[̀-ͯ]/g, '').trim().replace(/\s+/g, ' ').toLowerCase()
}

/**
 * Id determinístico: dar de alta dos veces a la misma persona (o volver a
 * sumar a alguien que se había ido) reactiva la MISMA fila, no la duplica.
 */
export function idPersonalLogistica(nombre: string): string {
  return `logistica:${normalizarNombre(nombre).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`
}

export interface RosterLogistica {
  /** A quién se le pueden asignar tareas HOY (en el orden de la lista). */
  activos: string[]
  /** Todos los que alguna vez fueron del equipo: para que los reportes no pierdan historia. */
  todos: string[]
  /** true = la lista sale de la tabla; false = lista fija de respaldo. */
  editable: boolean
}

/** La ÚNICA función que decide quién es del equipo (selectores y reportes salen de acá). */
export function rosterLogistica(personal: PersonalLogistica[]): RosterLogistica {
  const filas = personal.filter((p) => p.origen === 'logistica')
  if (filas.length === 0) {
    return { activos: [...RESPONSABLES_LOGISTICA], todos: [...RESPONSABLES_LOGISTICA], editable: false }
  }
  const ordenadas = [...filas].sort((a, b) =>
    (a.orden ?? 999) - (b.orden ?? 999) || a.nombre.localeCompare(b.nombre))
  const activos = ordenadas.filter((p) => p.activo).map((p) => p.nombre)
  // La lista fija entra en `todos`: alguien que estuvo antes de que existiera la
  // tabla y no se cargó igual tiene que seguir apareciendo en sus reportes.
  const todos = [...new Set([...ordenadas.map((p) => p.nombre), ...RESPONSABLES_LOGISTICA])]
  return { activos, todos, editable: true }
}

/**
 * Para los selectores: los activos + los que ya están elegidos aunque estén de
 * baja. Sin esto, una tarea asignada a alguien que se fue mostraría la
 * selección vacía y no habría forma de destildarlo.
 */
export function rosterConSeleccion(activos: string[], seleccion: string[]): { nombre: string; deBaja: boolean }[] {
  const extra = seleccion.filter((s) => s && !activos.includes(s))
  return [...activos.map((n) => ({ nombre: n, deBaja: false })), ...extra.map((n) => ({ nombre: n, deBaja: true }))]
}
