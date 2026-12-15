import { diasLaborablesDelRango } from './calendario'
import { fechaLocalISO } from './time'

// ============================================================
// v2.77 — "¡MULTIPLIQUEMOS PARA PODER COMPETIR!"
//
// Ratio de la campaña: transformadores aprobados por Laboratorio, por
// colaborador, AL AÑO.
//   - Partimos de 1/18.
//   - La competencia produce 1/42.
//
// EL CUIDADO: el 42 es ANUAL y lo que medimos es el MES EN CURSO. Comparar los
// trafos de 10 días contra 42 sería mentirle a la planta. Por eso:
//   - nuestro ratio se PROYECTA al año con el ritmo del mes (por día hábil);
//   - el 42 (y el 18) se PRORRATEAN al mes y a "lo que va del mes", para poder
//     decir "a esta altura la competencia llevaría N trafos".
//
// Qué cuenta (v2.78): transformador ENSAYADO Y APROBADO por Laboratorio, una
// sola vez por N° de serie, en el mes de su primera aprobación; sin
// reparaciones de servicio. Lo cuenta el servidor (función SQL
// `indicador_competencia`, ver docs/supabase_competir_lab_v2.78.sql), porque
// no todos los equipos tienen el laboratorio en su tablet.
//
// Días hábiles: lunes a viernes menos feriados cargados (mismo criterio que
// Ausentismo). El sábado de devolución no se cuenta como día: lo que se
// encube ese día suma igual al mes.
// ============================================================

export const RATIO_COMPETENCIA = 42
export const RATIO_PARTIDA = 18

/** Con menos de esto, la proyección anual es puro ruido (arranque del mes). */
const MIN_DIAS_PARA_PROYECTAR = 1

export interface IndicadorCompetir {
  /** 'YYYY-MM' del período. */
  mes: string
  /** Trafos aprobados por Laboratorio en el mes. */
  aprobados: number
  dotacion: number
  habilesMes: number
  /** Días hábiles ya transcurridos del mes, con la fracción del turno de hoy. */
  habilesTranscurridos: number
  habilesAnio: number
  /**
   * Trafos por colaborador por año, proyectados con el ritmo del mes.
   * null al arrancar el mes (todavía no hay base para proyectar) o sin dotación.
   */
  ratioActual: number | null
  /** Trafos que haría la competencia (1/42) con nuestra dotación, en el mes entero. */
  metaMes: number
  /** Ídem, pero en lo que va del mes. */
  metaALaFecha: number
  /** Lo que daría el ritmo de partida (1/18) en lo que va del mes. */
  partidaALaFecha: number
}

/** Primer día del mes y del mes siguiente, como 'YYYY-MM-DD' locales. */
export function limitesDelMes(ahora: Date): { desde: string; hastaExcl: string; ultimo: string } {
  const ini = new Date(ahora.getFullYear(), ahora.getMonth(), 1, 12)
  const sig = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 1, 12)
  const ult = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 0, 12)
  return { desde: fechaLocalISO(ini), hastaExcl: fechaLocalISO(sig), ultimo: fechaLocalISO(ult) }
}

/** Rango del mes en curso como ISO (medianoche local), para pedirle el conteo al servidor. */
export function rangoMesISO(ahora: Date): { desdeISO: string; hastaISO: string } {
  const ini = new Date(ahora.getFullYear(), ahora.getMonth(), 1, 0, 0, 0)
  const sig = new Date(ahora.getFullYear(), ahora.getMonth() + 1, 1, 0, 0, 0)
  return { desdeISO: ini.toISOString(), hastaISO: sig.toISOString() }
}

/**
 * Qué parte del turno de hoy ya pasó (0 a 1). Planta 07:00 a 16:00 de lunes a
 * jueves y 07:00 a 15:00 los viernes. Así, a las 11:00 del día 1 no se proyecta
 * el año como si el día ya hubiera terminado.
 */
export function fraccionTurnoHoy(ahora: Date): number {
  const dia = ahora.getDay()
  if (dia === 0 || dia === 6) return 0
  const cierre = dia === 5 ? 15 * 60 : 16 * 60
  const min = ahora.getHours() * 60 + ahora.getMinutes()
  return Math.min(1, Math.max(0, (min - 7 * 60) / (cierre - 7 * 60)))
}

export function calcularIndicador(aprobados: number, dotacion: number, ahora: Date = new Date()): IndicadorCompetir {
  const { desde, ultimo } = limitesDelMes(ahora)
  const hoy = fechaLocalISO(ahora)
  const ayer = fechaLocalISO(new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() - 1, 12))

  const habilesMes = diasLaborablesDelRango(desde, ultimo).length
  const anio = ahora.getFullYear()
  const habilesAnio = diasLaborablesDelRango(`${anio}-01-01`, `${anio}-12-31`).length
  const completos = ayer >= desde ? diasLaborablesDelRango(desde, ayer).length : 0
  const hoyHabil = diasLaborablesDelRango(hoy, hoy).length === 1
  const habilesTranscurridos = completos + (hoyHabil ? fraccionTurnoHoy(ahora) : 0)

  const dot = Number.isFinite(dotacion) && dotacion > 0 ? dotacion : 0
  const enc = Number.isFinite(aprobados) && aprobados > 0 ? aprobados : 0
  const porDia = (ratio: number) => (habilesAnio > 0 ? (ratio * dot) / habilesAnio : 0)

  const ratioActual = dot > 0 && habilesAnio > 0 && habilesTranscurridos >= MIN_DIAS_PARA_PROYECTAR
    ? (enc / habilesTranscurridos) * habilesAnio / dot
    : null

  return {
    mes: desde.slice(0, 7),
    aprobados: enc,
    dotacion: dot,
    habilesMes,
    habilesTranscurridos,
    habilesAnio,
    ratioActual,
    metaMes: porDia(RATIO_COMPETENCIA) * habilesMes,
    metaALaFecha: porDia(RATIO_COMPETENCIA) * habilesTranscurridos,
    partidaALaFecha: porDia(RATIO_PARTIDA) * habilesTranscurridos,
  }
}

/** "1/23" — el formato de la campaña. */
export function fmtRatio(r: number | null): string {
  return r == null ? '1/—' : `1/${Math.round(r)}`
}

/** Color según dónde está el ratio entre la partida y la competencia. */
export function tonoRatio(r: number | null): 'bajo' | 'medio' | 'meta' | 'sin' {
  if (r == null) return 'sin'
  if (r >= RATIO_COMPETENCIA) return 'meta'
  if (r > RATIO_PARTIDA) return 'medio'
  return 'bajo'
}
