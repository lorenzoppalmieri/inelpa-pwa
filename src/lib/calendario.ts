// Modelo de horario laboral de planta INELPA (todas las areas productivas).
//
// Turno productivo (la recuperacion de horas cuenta como tiempo estandar):
//   Lunes a Jueves: 07:00 - 16:00 normal, 16:00 - 17:00 recuperacion
//   Viernes:        07:00 - 15:00 normal, 15:00 - 16:00 recuperacion
//   Sabado/Domingo: no laborable
// Limpieza = ultimos 15 min del cierre NORMAL: Lun-Jue 15:45-16:00, Vie 14:45-15:00.
// La recuperacion va DESPUES de la limpieza (16-17 Lun-Jue, 15-16 Vie).
//
// Tiempo NO productivo (no cuenta como disponible ni se grafica como ocupado):
//   - Limpieza del area: ultimos 15 min del cierre normal (antes de recuperacion).
//   - Almuerzo: SOLO 30 min dentro de la franja 12:00-13:00, segun el grupo de
//     turno rotativo (cambia cada 15 dias). Los otros 30 min SON productivos.
//       Grupo A: almuerza 12:00-12:30  (12:30-13:00 produce)
//       Grupo B: almuerza 12:30-13:00  (12:00-12:30 produce)
//
// Todas las funciones trabajan en hora LOCAL del navegador (la tablet de planta).

export interface Tramo { iniMin: number; finMin: number } // minutos desde 00:00 del dia

// Grupo de turno de almuerzo (rotativo por sector/linea, lo elige el planificador).
export type GrupoAlmuerzo = 'A' | 'B'
export const GRUPO_ALMUERZO_DEFAULT: GrupoAlmuerzo = 'A'

const APERTURA_MIN = 7 * 60       // 07:00
const LIMPIEZA_MIN = 15           // ultimos 15 min sin produccion

// ============================================================
// v2.43 — HORARIO UNIFICADO DE NOVIEMBRE 2026 (comunicado de RRHH)
//
// Desde el 1/11/2026:
//   1) Toda la empresa: Lun-Jue 07:00-16:00, Vie 07:00-15:00. La planta ya
//      tenía ese horario; el que cambia es el PAÑOL (antes 08:00-17:00).
//   2) SE TERMINA LA RECUPERACIÓN DIARIA: la franja 16-17 (vie 15-16) deja de
//      existir. Las tareas viejas la conservan para sus días anteriores al 1/11
//      (los KPIs de octubre y de antes no se mueven): el corte es POR DÍA, no
//      por tarea. Una tarea que cruza el 31/10 cuenta su recuperación hasta el
//      31 y desde el 1/11 ya no.
//   3) ÚLTIMO SÁBADO DEL MES, 06:00-15:00: devolución de horas. Generalmente
//      trabajos de mantenimiento (se cargan como tareas no productivas), aunque
//      puede haber producción. Mismas reglas que un día de semana: 30' de
//      almuerzo del grupo y 15' de limpieza antes del cierre (14:45-15:00).
//
// EL SÁBADO NO ES UN DÍA COMO LOS DEMÁS (decisión de Lorenzo): va solo quien
// devuelve horas, así que:
//   - La COLA del Gantt no se corre sola al sábado. Solo caen ahí las tareas
//     planificadas o iniciadas ese sábado (ver `permitirSabado`).
//   - Al MEDIR el tiempo de algo, el sábado cuenta solo si el intervalo empieza
//     o termina ese sábado (alguien estuvo trabajando ahí). Una tarea que quedó
//     abierta del viernes al lunes NO suma el sábado: si se sumara, cada tarea
//     abierta el último fin de semana del mes ganaría 8 h de "Tiempo Real".
//     Límite conocido: si alguien retoma el sábado una tarea del viernes y la
//     termina el lunes, el sábado no se le cuenta.
// ============================================================
export const VIGENCIA_HORARIO_UNIFICADO = '2026-11-01'
const SAB_APERTURA_MIN = 6 * 60   // 06:00
const SAB_CIERRE_MIN = 15 * 60    // 15:00

/** ¿El día ya está bajo el horario de noviembre 2026? */
function enHorarioUnificado(d: Date): boolean {
  return fechaLocalISO(d) >= VIGENCIA_HORARIO_UNIFICADO
}

/** ¿Todavía se puede ACTIVAR la recuperación diaria? (para las pantallas) */
export function recuperacionDiariaVigente(d: Date = new Date()): boolean {
  return !enHorarioUnificado(d)
}

/** ¿Es el último sábado del mes (desde noviembre 2026) y no es feriado? */
export function esSabadoDevolucion(d: Date): boolean {
  if (d.getDay() !== 6 || !enHorarioUnificado(d) || esFeriado(d)) return false
  const diasDelMes = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  return d.getDate() + 7 > diasDelMes
}

const mismoDia = (a: Date, b: Date): boolean => fechaLocalISO(a) === fechaLocalISO(b)

// ============================================================
// FERIADOS / dias no laborables (v1.17). Set de fechas 'YYYY-MM-DD' que el
// planificador carga; el calendario las trata como dia cerrado (planta sin
// produccion, igual que un domingo). Se carga al iniciar y se actualiza cuando
// cambian (ver syncEngine / Dexie). Es un set en memoria para no plumar el
// parametro por todas las funciones del calendario.
// ============================================================
let FERIADOS: Set<string> = new Set()
export function setFeriados(fechas: string[]): void { FERIADOS = new Set(fechas) }
function fechaLocalISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
export function esFeriado(d: Date): boolean { return FERIADOS.has(fechaLocalISO(d)) }

// ============================================================
// JORNADA REDUCIDA / HORARIO ESPECIAL (v2.89)
//
// Un día cargado en Feriados puede no ser un cierre completo sino un horario
// distinto (24/12/2026: la planta trabaja hasta las 11:00). Ese día los únicos
// minutos de planta son los de la franja, para TODO: cascada del Gantt, tiempo
// real, demoras, paradas, OEE y pañol.
//
// - Es la franja EXACTA que se cargó: ese día no se descuentan los 15' de
//   limpieza ni hay recuperación. El almuerzo solo si la franja lo cruza.
// - No abre un fin de semana (sí ajusta el sábado de devolución de horas).
// - Los días sin jornada especial no pasan por acá: su cálculo es el de siempre.
// ============================================================
let JORNADAS: Map<string, Tramo> = new Map()

function horaAMin(h?: string): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(h ?? '')
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN
}

export function setJornadasEspeciales(js: { fecha: string; desde?: string; hasta?: string }[]): void {
  JORNADAS = new Map()
  for (const j of js) {
    const iniMin = horaAMin(j.desde), finMin = horaAMin(j.hasta)
    if (finMin > iniMin) JORNADAS.set(j.fecha, { iniMin, finMin }) // con NaN da false: se ignora
  }
}

/** Franja trabajada (minutos desde las 00:00) si ese día tiene horario especial. */
export function jornadaEspecialDe(d: Date): Tramo | undefined { return JORNADAS.get(fechaLocalISO(d)) }

// ============================================================
// AUSENCIAS POR COLABORADOR (v2.04)
//
// Un feriado cierra la planta para TODOS. Una ausencia cierra el día para UNA
// persona: si Fulano faltó el martes, el martes no existe para SUS tareas, pero
// sí para las del resto.
//
// Se resuelve con el mismo patrón que los feriados —un registro en memoria que
// el sync actualiza— pero indexado por colaborador. Vive acá y no como
// parámetro de cada función porque habría que plumarlo por todo el calendario.
//
// CONSECUENCIA QUE HAY QUE TENER PRESENTE: cargar una ausencia REESCRIBE el
// pasado. Los KPIs de ese día se recalculan solos la próxima vez que alguien
// los mira, porque todo se deriva de los timestamps. Es lo correcto, pero
// significa que un número puede cambiar sin que nadie haya tocado una tarea.
// ============================================================
let AUSENCIAS: Map<string, Set<string>> = new Map()

/** @param porUsuario usuarioId -> fechas 'YYYY-MM-DD' en que faltó. */
export function setAusencias(porUsuario: Map<string, Set<string>>): void {
  AUSENCIAS = porUsuario
}

/** true si ESE colaborador faltó ese día. Sin operario, siempre false. */
export function estaAusente(operarioId: string | undefined, d: Date): boolean {
  if (!operarioId) return false
  return AUSENCIAS.get(operarioId)?.has(fechaLocalISO(d)) === true
}

/**
 * v2.03 — Instante de APERTURA DE PLANTA (07:00) del mismo día local de `iso`.
 *
 * Lo usa el cálculo de huecos de tiempo muerto para medir desde que abre la
 * planta hasta que el operario arranca su primera tarea del día. Si ese día
 * está cerrado (finde o feriado), `minutosLaborablesEntre` devuelve 0 igual: no
 * hace falta chequearlo acá.
 */
/**
 * v2.05 — Días LABORABLES de un rango, como 'YYYY-MM-DD'.
 *
 * Para cargar ausencias largas (vacaciones, licencia médica, maternidad) sin
 * generar filas de sábados, domingos ni feriados: esos días ya están cerrados
 * para todos, marcarlos como ausencia no cambia ningún cálculo y solo ensucia
 * el listado. Una licencia de 15 días corridos son ~11 filas, no 15.
 *
 * @param desde 'YYYY-MM-DD' inclusive
 * @param hasta 'YYYY-MM-DD' inclusive. Si es anterior a `desde`, devuelve [].
 */
export function diasLaborablesDelRango(desde: string, hasta: string): string[] {
  const out: string[] = []
  if (!desde || !hasta || hasta < desde) return out
  // Se construye en hora local del mediodía para que ningún corrimiento de
  // huso empuje la fecha al día anterior.
  const cursor = new Date(`${desde}T12:00:00`)
  const fin = new Date(`${hasta}T12:00:00`)
  let guard = 0
  while (cursor <= fin && guard++ < 3000) {
    const dia = cursor.getDay()
    const finde = dia === 0 || dia === 6
    if (!finde && !esFeriado(cursor)) out.push(fechaLocalISO(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }
  return out
}

export function aperturaDelDia(iso: string): string {
  const d = new Date(iso)
  // v2.43: el sábado de devolución abre a las 06:00. v2.89: o la hora especial.
  const esp = jornadaEspecialDe(d)
  const ap = esp ? esp.iniMin : esSabadoDevolucion(d) ? SAB_APERTURA_MIN : APERTURA_MIN
  d.setHours(Math.floor(ap / 60), ap % 60, 0, 0)
  return d.toISOString()
}

// Franja de 30 min de almuerzo segun el grupo (dentro de 12:00-13:00).
export function tramoAlmuerzo(grupo: GrupoAlmuerzo): Tramo {
  return grupo === 'B'
    ? { iniMin: 12 * 60 + 30, finMin: 13 * 60 } // 12:30 - 13:00
    : { iniMin: 12 * 60, finMin: 12 * 60 + 30 } // 12:00 - 12:30
}

// ============================================================
// v1.92 — VENTANA EN LA QUE SE PUEDE REGISTRAR EL ALMUERZO
//
// Regla de planta (dirección + RRHH): son 30 minutos y se comen entre las 12 y
// las 13. Antes nada lo impedía: un operario salía a comprar comida 12:30 antes
// y marcaba "Almuerzo" a las 11:45, sumando 45' de pausa no productiva que se
// descontaban del tiempo real.
//
// Se valida la VENTANA (12:00-13:00) para TODOS, sin distinguir grupo A/B: el
// escalonamiento existe para el cálculo de capacidad, pero hoy ningún sector ni
// colaborador tiene grupo asignado, así que restringir por grupo bloquearía a
// gente sin dato. La ventana única cubre los dos turnos.
//
// Solo aplica al ALMUERZO. Una rotura de máquina o una falta de material se
// registran a cualquier hora — si no, esas horas pasarían a demora sin justificar.
// ============================================================
export const ALMUERZO_VENTANA: Tramo = { iniMin: 12 * 60, finMin: 13 * 60 }

/** true si `d` cae dentro de la ventana en que se puede marcar el almuerzo. */
export function dentroVentanaAlmuerzo(d: Date = new Date()): boolean {
  const min = d.getHours() * 60 + d.getMinutes()
  return min >= ALMUERZO_VENTANA.iniMin && min < ALMUERZO_VENTANA.finMin
}

/** "12:00" / "13:00" — para armar el mensaje sin repetir los números. */
export function ventanaAlmuerzoTexto(): string {
  const f = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  return `${f(ALMUERZO_VENTANA.iniMin)} y las ${f(ALMUERZO_VENTANA.finMin)}`
}

// Cierre del turno NORMAL (donde cae la limpieza de fin de jornada).
// dow: 0=Dom .. 6=Sab. null = no laborable.
function cierreNormalMin(dow: number): number | null {
  if (dow >= 1 && dow <= 4) return 16 * 60 // Lun-Jue
  if (dow === 5) return 15 * 60            // Vie
  return null                              // Sab/Dom
}
// Cierre con recuperacion de horas (limite del tiempo productivo del dia).
function cierreRecupMin(dow: number): number | null {
  if (dow >= 1 && dow <= 4) return 17 * 60 // Lun-Jue
  if (dow === 5) return 16 * 60            // Vie
  return null                              // Sab/Dom
}

/** v2.89 — horario normal de planta de ese día ('HH:MM'), o null si no abre. */
export function horarioEstandar(d: Date): { desde: string; hasta: string } | null {
  const sab = esSabadoDevolucion(d)
  const cierre = sab ? SAB_CIERRE_MIN : cierreNormalMin(d.getDay())
  if (cierre == null) return null
  const f = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
  return { desde: f(sab ? SAB_APERTURA_MIN : APERTURA_MIN), hasta: f(cierre) }
}

// Minutos transcurridos desde las 00:00 del dia para una fecha dada.
function minDelDia(d: Date): number {
  return d.getHours() * 60 + d.getMinutes() + d.getSeconds() / 60
}

// Nueva fecha en el mismo dia que `base` pero a `min` minutos desde 00:00.
function conMinutos(base: Date, min: number): Date {
  const d = new Date(base)
  d.setHours(0, 0, 0, 0)
  d.setMinutes(min)
  return d
}

// Tramos productivos de un dia concreto (vacio si no es laborable):
//   1) Manana:       apertura -> inicio del almuerzo del grupo
//   2) Tarde:        fin del almuerzo -> inicio limpieza (cierre normal - 15 min)
//   3) Recuperacion: cierre normal -> cierre con recuperacion (productivo estandar)
// La limpieza queda como hueco entre 2 y 3. El almuerzo (30 min del grupo) queda
// como hueco entre 1 y 2; los otros 30 min de 12-13 son productivos (van en 1 o 2).
// `recupMin` (default 60): minutos de la franja de recuperacion (16-17 Lun-Jue /
// 15-16 Vie) que se cuentan como tiempo productivo. 60 = la hora entera; 30 = media
// hora (cierre a 16:30 / 15:30); 0 = el dia cierra estricto en la hora normal
// (16:00 / 15:00). El planning/capacidad usa 60 (default); el tiempo neto de una
// tarea usa lo que el operario marco (0/30/60). Se topea al maximo de 60 min.
// `sinAlmuerzo` (default false): si es true, NO se descuenta la franja fija de
// almuerzo (12-13 cuenta como productivo). Se usa para el calculo de Tiempo Real,
// donde el almuerzo se descuenta por la PARADA que marca el operario, no por una
// franja teorica (evita doble conteo y refleja el horario real de cada uno).
// `operarioId` (v2.04): si se pasa y ese colaborador estuvo AUSENTE ese dia, el
// dia no tiene tramos productivos PARA EL. Se omite en planificacion/capacidad,
// donde interesa la planta y no una persona.
export function tramosLaborables(
  fecha: Date,
  grupo: GrupoAlmuerzo = GRUPO_ALMUERZO_DEFAULT,
  recupMin = 60,
  sinAlmuerzo = false,
  operarioId?: string,
  /**
   * v2.43: ¿se abre el último sábado del mes? Por defecto NO (la planta y la
   * cola no cuentan con él). Lo prenden la medición cuando el intervalo toca
   * ese sábado y la cascada para tareas planificadas/iniciadas ese día.
   */
  sabado = false,
): Tramo[] {
  if (esFeriado(fecha)) return [] // v1.17: feriado -> planta cerrada todo el dia
  if (estaAusente(operarioId, fecha)) return [] // v2.04: falto -> el dia no existe para el
  const esSab = sabado && esSabadoDevolucion(fecha)
  const apertura = esSab ? SAB_APERTURA_MIN : APERTURA_MIN
  const normal = esSab ? SAB_CIERRE_MIN : cierreNormalMin(fecha.getDay())
  // v2.43: el sábado no tiene recuperación; desde el 1/11 ningún día la tiene.
  const recup = esSab ? SAB_CIERRE_MIN : cierreRecupMin(fecha.getDay())
  if (normal == null || recup == null) return []
  // v2.89: jornada especial -> la franja cargada y nada más.
  const esp = jornadaEspecialDe(fecha)
  if (esp) {
    if (sinAlmuerzo) return [{ ...esp }]
    const alm = tramoAlmuerzo(grupo)
    return [
      { iniMin: esp.iniMin, finMin: Math.min(esp.finMin, alm.iniMin) },
      { iniMin: Math.max(esp.iniMin, alm.finMin), finMin: esp.finMin },
    ].filter((t) => t.finMin > t.iniMin)
  }
  const recupEfectiva = enHorarioUnificado(fecha) ? 0 : recupMin
  const iniLimpieza = normal - LIMPIEZA_MIN
  const tramos: Tramo[] = []
  if (sinAlmuerzo) {
    if (apertura < iniLimpieza) tramos.push({ iniMin: apertura, finMin: iniLimpieza })
  } else {
    const alm = tramoAlmuerzo(grupo)
    if (apertura < alm.iniMin) tramos.push({ iniMin: apertura, finMin: alm.iniMin })
    if (alm.finMin < iniLimpieza) tramos.push({ iniMin: alm.finMin, finMin: iniLimpieza })
  }
  // Franja de recuperacion fraccional: desde el cierre normal, tantos minutos como
  // marco el operario, con tope en el cierre con recuperacion (la hora completa).
  // v2.43: solo para días anteriores al 1/11/2026.
  if (recupEfectiva > 0 && normal < recup) {
    tramos.push({ iniMin: normal, finMin: Math.min(recup, normal + recupEfectiva) })
  }
  return tramos.filter((t) => t.finMin > t.iniMin)
}

// ============================================================
// JORNADA PRODUCTIVA PURA (v2.10) — CONSTANTE UNICA DE LA APP
//
// Lorenzo (10/9/2026): "la jornada de tiempo productivo es de 9 h, pero si
// descontamos el almuerzo (30') y la limpieza (15') nos da una jornada
// productiva pura de 8:15".
//
//   Lun-Jue: 07:00-16:00 = 540' − 15' limpieza − 30' almuerzo = 495'
//   Viernes: 07:00-15:00 = 480' − 15' limpieza − 30' almuerzo = 435'
//
// NO CONFUNDIR con los 525' de "planta abierta" (540 − 15), que es la base del
// Tiempo Real de una tarea: ahí el almuerzo NO se descuenta por franja fija
// sino por la PARADA que marca el operario (criterio de dirección, v1.16).
// Los dos números son correctos, cada uno para lo suyo:
//   - 525 -> cuánto tiempo estuvo la planta abierta.
//   - 495 -> cuánto tiempo pudo REALMENTE producir una persona.
// Todo lo que sea denominador de OEE o "cuántas jornadas" usa 495.
// ============================================================
export const JORNADA_PRODUCTIVA_MIN = 495

// Minutos productivos totales de un dia (para grilla / capacidad).
//
// OJO: por defecto `recupMin` vale 60, asi que ESTO INCLUYE la hora de
// recuperacion -> 555 Lun-Jue y 495 Vie, no 495/435. Es a proposito: la grilla
// de capacidad planifica contando con que la franja de recuperacion se puede
// usar. Para la jornada productiva PURA (sin recuperacion) usar
// JORNADA_PRODUCTIVA_MIN o medir con recupMin = 0.
export function minutosProductivosDia(fecha: Date, grupo: GrupoAlmuerzo = GRUPO_ALMUERZO_DEFAULT): number {
  return tramosLaborables(fecha, grupo).reduce((s, t) => s + (t.finMin - t.iniMin), 0)
}

// ============================================================
// v2.32 — LAS AUSENCIAS TAMBIÉN CUENTAN PARA PLANIFICAR, no solo para medir.
//
// En v2.04 las ausencias se conectaron a la MEDICIÓN: `tramosLaborables` recibe
// el `operarioId` y, si ese día la persona faltó, devuelve el día vacío (igual
// que un fin de semana). Así el Tiempo Real no le cuenta el día que no vino.
//
// Pero estas tres funciones —las que usa la CASCADA del Gantt para encadenar
// tareas— nunca le pasaban el colaborador. Resultado reportado (28/9/2026):
// Florencia tenía cargada una ausencia el lunes 28 y el Gantt le seguía
// dibujando las pendientes ese lunes. Los feriados sí se saltaban porque no
// dependen de la persona.
//
// Ahora aceptan `operarioId` y lo bajan a `tramosLaborables`. Sin él, se
// comportan exactamente igual que antes: nadie más cambia.
// ============================================================

// Primer instante productivo del proximo dia laborable posterior a `d`.
// v2.43: `sabadoOk(dia)` decide si el último sábado del mes se abre ese día, y
// se arranca en el PRIMER tramo real del día (el sábado abre a las 06:00).
function siguienteApertura(d: Date, grupo: GrupoAlmuerzo, recupMin = 60, operarioId?: string, sabadoOk?: (dia: Date) => boolean): Date {
  const n = new Date(d)
  n.setDate(n.getDate() + 1)
  n.setHours(0, 0, 0, 0)
  for (let i = 0; i < 14; i++) {
    const tr = tramosLaborables(n, grupo, recupMin, false, operarioId, !!sabadoOk?.(n))
    if (tr.length > 0) return conMinutos(n, tr[0].iniMin)
    n.setDate(n.getDate() + 1)
  }
  // Ausencia de más de dos semanas (licencia larga): se devuelve el día 15 y el
  // llamador vuelve a llamar — `proximoInstanteLaborable` tiene su propia guarda
  // y sigue avanzando hasta encontrar un día en que la persona esté.
  return conMinutos(n, APERTURA_MIN)
}

// Lleva un instante cualquiera al proximo instante productivo (>= al dado).
// Si ya esta dentro de un tramo, lo devuelve tal cual.
// v2.18: `recupMin` explicito. OJO CON EL DEFAULT DE 60: `tramosLaborables` lo
// tiene asi, de modo que quien no pase nada esta planificando DENTRO de la
// franja de recuperacion aunque el colaborador no la haya marcado. Se deja en 60
// para no cambiar el resto de los llamadores de un saque, pero `programar()`
// pasa el valor real de cada tarea (`minutosRecupTarea`, que es 0 si no la
// marco). Ver el comentario de minutosProductivosDia.
// v2.43: `permitirSabado` (default false) abre el último sábado del mes. Solo lo
// pasa la cascada para tareas planificadas o iniciadas ese sábado.
export function proximoInstanteLaborable(iso: string, grupo: GrupoAlmuerzo = GRUPO_ALMUERZO_DEFAULT, recupMin = 60, operarioId?: string, permitirSabado = false): string {
  let cursor = new Date(iso)
  let guard = 0
  const sabadoOk = () => permitirSabado
  while (guard++ < 4000) {
    const curMin = minDelDia(cursor)
    const tr = tramosLaborables(cursor, grupo, recupMin, false, operarioId, permitirSabado).find((t) => curMin < t.finMin)
    if (tr) {
      if (curMin < tr.iniMin) return conMinutos(cursor, tr.iniMin).toISOString()
      return cursor.toISOString()
    }
    cursor = siguienteApertura(cursor, grupo, recupMin, operarioId, sabadoOk)
  }
  return cursor.toISOString()
}

// Avanza `minutos` de tiempo PRODUCTIVO desde `inicioISO`, saltando el almuerzo
// del grupo, limpieza, fines de turno y fines de semana. Devuelve el ISO final.
//
// Es lo que hace que una tarea que no entra en lo que queda del dia siga al
// siguiente, y que la cola del viernes a la tarde caiga el lunes a las 07:00.
export function sumarMinutosLaborables(inicioISO: string, minutos: number, grupo: GrupoAlmuerzo = GRUPO_ALMUERZO_DEFAULT, recupMin = 60, operarioId?: string, permitirSabado = false): string {
  let cursor = new Date(proximoInstanteLaborable(inicioISO, grupo, recupMin, operarioId, permitirSabado))
  let restante = Math.max(0, minutos)
  let guard = 0
  const sabadoOk = () => permitirSabado
  while (restante > 0 && guard++ < 4000) {
    const curMin = minDelDia(cursor)
    const tramos = tramosLaborables(cursor, grupo, recupMin, false, operarioId, permitirSabado)
    const tr = tramos.find((t) => curMin < t.finMin)
    if (!tr) { cursor = siguienteApertura(cursor, grupo, recupMin, operarioId, sabadoOk); continue }
    if (curMin < tr.iniMin) cursor = conMinutos(cursor, tr.iniMin)
    const ini = minDelDia(cursor)
    const disponible = tr.finMin - ini
    if (disponible >= restante) {
      cursor = conMinutos(cursor, ini + restante)
      restante = 0
    } else {
      restante -= disponible
      const sig = tramos.find((t) => t.iniMin >= tr.finMin)
      cursor = sig ? conMinutos(cursor, sig.iniMin) : siguienteApertura(cursor, grupo, recupMin, operarioId, sabadoOk)
    }
  }
  return cursor.toISOString()
}

// Minutos de tiempo PRODUCTIVO entre dos instantes (descuenta almuerzo, limpieza,
// fuera de turno y fines de semana). Base para Disponibilidad real del OEE.
// Algoritmo: avanza tramo-por-tramo (no minuto a minuto), saltando de tramo
// productivo al siguiente y de dia laborable al siguiente -> liviano aunque la
// tarea dure varios dias (cota de iteraciones por guarda).
export function minutosLaborablesEntre(
  aIso?: string,
  bIso?: string,
  grupo: GrupoAlmuerzo = GRUPO_ALMUERZO_DEFAULT,
  recupMin = 60,
  sinAlmuerzo = false,
  /** v2.04: si ese colaborador faltó, sus días de ausencia no suman minutos. */
  operarioId?: string,
): number {
  if (!aIso || !bIso) return 0
  const a = new Date(aIso)
  const b = new Date(bIso)
  if (b <= a) return 0
  // v2.43: el último sábado del mes cuenta solo si el intervalo EMPIEZA o
  // TERMINA ese sábado (hubo alguien trabajando). Ver la nota de VIGENCIA.
  const sabadoOk = (dia: Date) => mismoDia(dia, a) || mismoDia(dia, b)
  let cursor = new Date(a)
  let total = 0
  let guard = 0
  while (cursor < b && guard++ < 8000) {
    const curMin = minDelDia(cursor)
    const tramos = tramosLaborables(cursor, grupo, recupMin, sinAlmuerzo, operarioId, sabadoOk(cursor))
    const tr = tramos.find((t) => curMin < t.finMin)
    if (!tr) { cursor = siguienteApertura(cursor, grupo, recupMin, undefined, sabadoOk); continue }
    const inicioTramo = curMin < tr.iniMin ? conMinutos(cursor, tr.iniMin) : new Date(cursor)
    const finTramo = conMinutos(cursor, tr.finMin)
    const hasta = finTramo < b ? finTramo : b
    if (hasta > inicioTramo) total += (hasta.getTime() - inicioTramo.getTime()) / 60000
    const sig = tramos.find((t) => t.iniMin >= tr.finMin)
    cursor = sig ? conMinutos(cursor, sig.iniMin) : siguienteApertura(cursor, grupo, recupMin, undefined, sabadoOk)
  }
  return Math.round(total)
}

// ============================================================
// TIEMPO NETO PRODUCTIVO de una tarea (corrige el bug de restar timestamps
// crudos). Descuenta: fines de semana, franja nocturna (cierre -> 07:00), y los
// 30 min del almuerzo del grupo. La franja de recuperacion (16-17 / 15-16) se
// cuenta SOLO si la tarea la tiene habilitada (horaRecuperacion = true).
// ============================================================
export interface ConfigTiempoNeto {
  grupo?: GrupoAlmuerzo          // turno de almuerzo del sector (default A)
  horaRecuperacion?: boolean     // legacy: true = 60 min de recuperacion
  recupMin?: number              // v1.40: minutos EXACTOS de recuperacion (0/30/60)
  sinAlmuerzo?: boolean          // no descontar franja fija de almuerzo (se resta por parada real)
  // v2.04: colaborador de la tarea. Si falto ese dia, el dia no suma minutos
  // PARA EL. Se pasa siempre que se mida el tiempo de una tarea; se omite en
  // planificacion y capacidad, donde interesa la planta y no una persona.
  operarioId?: string
}

// ============================================================
// HORARIO DEL PAÑOL (LOGISTICA): Lun-Jue 08:00-17:00 y Viernes 08:00-16:00
// (sin almuerzo partido). Mide tiempos de respuesta solo dentro de la jornada;
// lo de afuera (p.ej. arrancar 07:00, o el finde) NO penaliza los KPIs.
// ============================================================
// v2.43: desde el 1/11/2026 el pañol pasa al horario unificado de la empresa
// (Lun-Jue 07:00-16:00, Vie 07:00-15:00). Antes de esa fecha se mide con el
// horario viejo, para que los KPIs de logística de octubre no se muevan.
// v2.90 (Lorenzo, 23/12/2026): "pañol mismo horario que producción". Cierra los
// feriados cargados (antes los contaba como día normal) y abre el sábado de
// devolución de horas con la misma regla de medición que la planta: solo si el
// intervalo empieza o termina ese sábado.
// v2.89: con jornada especial cierra toda la empresa, pañol incluido.
function aperturaPanol(d: Date): number { return jornadaEspecialDe(d)?.iniMin ?? aperturaPanolNormal(d) }
function aperturaPanolNormal(d: Date): number { return esSabadoDevolucion(d) ? SAB_APERTURA_MIN : enHorarioUnificado(d) ? 7 * 60 : 8 * 60 }
// Cierre segun el dia (getDay(): 5 = viernes).
export function cierrePanol(d: Date): number {
  const esp = jornadaEspecialDe(d)
  if (esp) return esp.finMin
  if (esSabadoDevolucion(d)) return SAB_CIERRE_MIN
  const viernes = d.getDay() === 5
  if (enHorarioUnificado(d)) return viernes ? 15 * 60 : 16 * 60
  return viernes ? 16 * 60 : 17 * 60
}

export function minutosLaboralesLogistica(aIso?: string, bIso?: string): number {
  if (!aIso || !bIso) return 0
  const a = new Date(aIso), b = new Date(bIso)
  if (b <= a) return 0
  let cursor = new Date(a)
  let total = 0
  let guard = 0
  while (cursor < b && guard++ < 4000) {
    const dow = cursor.getDay()
    const sabado = esSabadoDevolucion(cursor) && (mismoDia(cursor, a) || mismoDia(cursor, b))
    if (dow === 0 || (dow === 6 && !sabado) || esFeriado(cursor)) { // cerrado -> día siguiente
      cursor.setDate(cursor.getDate() + 1); cursor.setHours(0, 0, 0, 0); continue
    }
    const logFin = cierrePanol(cursor)
    const logIni = aperturaPanol(cursor)
    const cur = minDelDia(cursor)
    if (cur >= logFin) { // despues del cierre -> dia siguiente
      cursor.setDate(cursor.getDate() + 1); cursor.setHours(0, 0, 0, 0); continue
    }
    const ini = cur < logIni ? conMinutos(cursor, logIni) : new Date(cursor)
    const fin = conMinutos(cursor, logFin)
    const hasta = fin < b ? fin : b
    if (hasta > ini) total += (hasta.getTime() - ini.getTime()) / 60000
    cursor = conMinutos(cursor, logFin) // saltar al cierre y de ahi al dia sig.
  }
  return Math.round(total)
}

// ============================================================
// MOTOR DE HORAS HABILES (v1.45) — funcion utilitaria PUBLICA.
//
// Devuelve los minutos PRODUCTIVOS entre dos instantes, descontando todo lo que
// cae fuera del calendario de planta:
//   Lun-Jue  07:00 - 16:00
//   Viernes  07:00 - 15:00
//   Sab/Dom  cerrado (0)         Feriados cargados: cerrado (0)
//   Recuperacion: si la tarea la tiene activada, ese dia la franja se extiende
//     30 o 60 min (16:30/17:00 L-J, 15:30/16:00 Vie).
//
// USARLA SIEMPRE en vez de restar fechas (minutosEntre). Sin esto, una parada que
// arranca 11:16 y se resuelve 07:45 del dia siguiente figuraba como 20h 30m
// cuando en realidad son ~5h 29m de planta abierta.
//
// `minutosRecuperacion`: 0 / 30 / 60. Para una tarea, pasar minutosRecupTarea(t).
// ============================================================
export function calcularTiempoProductivo(
  inicio?: string | Date,
  fin?: string | Date,
  minutosRecuperacion = 0,
  grupo: GrupoAlmuerzo = GRUPO_ALMUERZO_DEFAULT,
): number {
  if (!inicio || !fin) return 0
  const a = inicio instanceof Date ? inicio.toISOString() : inicio
  const b = fin instanceof Date ? fin.toISOString() : fin
  // sinAlmuerzo = true: el almuerzo NO se descuenta por franja teorica; se
  // descuenta por la parada real que marca el operario (criterio de direccion).
  return minutosLaborablesEntre(a, b, grupo, minutosRecuperacion, true)
}

export function calcularTiempoNetoProductivo(
  inicio: Date,
  fin: Date,
  config: ConfigTiempoNeto = {},
): number {
  const grupo = config.grupo ?? GRUPO_ALMUERZO_DEFAULT
  // v1.40: minutos exactos de recuperacion (0/30/60). Cae al booleano legacy
  // (true = 60). Por defecto 0 = cierre estricto.
  const recupMin = config.recupMin ?? (config.horaRecuperacion ? 60 : 0)
  return minutosLaborablesEntre(
    inicio.toISOString(), fin.toISOString(), grupo, recupMin,
    config.sinAlmuerzo ?? false, config.operarioId,
  )
}
