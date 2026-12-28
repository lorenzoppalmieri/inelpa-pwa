import { type PointerEvent as ReactPointerEvent, useEffect, useMemo, useRef, useState } from 'react'
import type { Tarea, EstadoTarea, Maquina } from '../../types'
import { sectorById, causaLabel, esParadaNoProductiva, nombreSemielaborado, minutosRecupTarea } from '../../types'
import { componentePorCodigo } from '../../data/catalogo'
import { hhmm, fmtDur, isoWeek, fechaCorta } from '../../lib/time'
import { proximoInstanteLaborable, tramosLaborables, calcularTiempoNetoProductivo, calcularTiempoProductivo, estaAusente, esSabadoDevolucion, jornadaEspecialDe, type GrupoAlmuerzo } from '../../lib/calendario'
import { programar, capacidadRecurso, encadenaPorPersona, describirMotivo, type Plan } from '../../lib/programacion'
import { desglosePausas, demoraSinJustificarHasta, type TramoPausa } from '../../lib/kpi'
import { guardarTarea } from '../../sync/syncEngine'

// Ventana horaria visible de cada dia (turno de planta: 07:00 - 17:00 reloj
// visible). La franja 16:00-17:00 es recuperacion de horas y cuenta como
// produccion estandar (definida en lib/calendario.ts).
// v2.43: H_INI deja de ser fija. Las semanas que muestran el ÚLTIMO SÁBADO del
// mes (devolución de horas, abre 06:00) arrancan la grilla a las 06:00 para que
// esa primera hora se vea; el resto de las semanas siguen en 07:00 y no cambian.
// Se recalcula al principio de cada render (ver `ajustarVentanaHoraria`); es un
// valor de módulo porque lo leen los helpers de abajo y el render por igual.
let H_INI = 7
const H_FIN = 17
let DAY_MIN = (H_FIN - H_INI) * 60 // 600
function ajustarVentanaHoraria(dias: Date[]): void {
  H_INI = dias.some((d) => esSabadoDevolucion(d)) ? 6 : 7
  // v2.89: una jornada especial que abre más temprano también tiene que verse.
  for (const d of dias) { const e = jornadaEspecialDe(d); if (e) H_INI = Math.min(H_INI, Math.floor(e.iniMin / 60)) }
  DAY_MIN = (H_FIN - H_INI) * 60
}
const PX_HORA: Record<number, number> = { 1: 150, 2: 92, 4: 58 }
const SIN_ASIGNAR = '__sin__'

const COLOR: Record<EstadoTarea, string> = {
  pendiente: 'var(--estado-pendiente)',
  en_proceso: 'var(--estado-proceso)',
  pausada: 'var(--estado-pausa)',
  finalizada: 'var(--estado-fin)',
}

function minClock(d: Date): number { return d.getHours() * 60 + d.getMinutes() }
function mismaFecha(a: Date, b: Date): boolean { return a.toDateString() === b.toDateString() }

// v1.18: rango inicio–fin para el tooltip. Siempre muestra el DIA al inicio; si
// la tarea CRUZA de un dia a otro, repite el dia tambien en el fin (evita que el
// planificador confunda si el proceso quedo dentro de la misma jornada o la cruzo).
function rangoFechaHora(aIso: string, bIso: string): string {
  const a = new Date(aIso), b = new Date(bIso)
  return mismaFecha(a, b)
    ? `${fechaCorta(aIso)} ${hhmm(aIso)}–${hhmm(bIso)}`
    : `${fechaCorta(aIso)} ${hhmm(aIso)}–${fechaCorta(bIso)} ${hhmm(bIso)}`
}

// v1.17: resumen de paradas de una tarea para el tooltip de la barra (causa +
// horario inicio-fin + duracion). Marca el almuerzo/pausa como no productivo.
// v1.45: la duracion se mide en HORAS HABILES (calcularTiempoProductivo). Antes
// restaba fechas crudas, asi que una parada de 11:16 a 07:45 del dia siguiente
// figuraba como "20h 30m" contando la fabrica cerrada.
function resumenParadas(t: Tarea): string {
  const tramos = desglosePausas(t)
  if (tramos.length === 0) return ''
  const just = tramos.filter((x) => x.productiva).reduce((a, x) => a + x.minutos, 0)
  const noProd = tramos.filter((x) => !x.productiva).reduce((a, x) => a + x.minutos, 0)
  const lineas = tramos.map((x) => {
    const etq = x.label + (x.productiva ? '' : ' (no cuenta como demora)')
    const rango = x.abierta ? `desde ${hhmm(x.inicio)} · SIN CERRAR` : `${hhmm(x.inicio)}–${hhmm(x.fin)}`
    return `• ${etq}: ${rango} (${fmtDur(x.minutos)})`
  })
  const totales = [
    `Demora justificada: ${fmtDur(just)}`,
    noProd > 0 ? `Almuerzo / pausas: ${fmtDur(noProd)} (descontado del tiempo real)` : '',
  ].filter(Boolean).join('\n')
  return `\n— Paradas —\n${lineas.join('\n')}\n${totales}`
}

function lunesDeSemana(d: Date): Date {
  const r = new Date(d); r.setHours(0, 0, 0, 0)
  const dow = (r.getDay() + 6) % 7
  r.setDate(r.getDate() - dow)
  return r
}
function sumarDias(d: Date, n: number): Date { const r = new Date(d); r.setDate(r.getDate() + n); return r }

// Bandas NO productivas de un dia (complemento de tramos laborables en [7,17]).
function bandasMuertasDia(day: Date, grupo: GrupoAlmuerzo): { ini: number; fin: number }[] {
  // v2.43: el último sábado del mes se dibuja abierto (06:00-15:00).
  const tramos = tramosLaborables(day, grupo, 60, false, undefined, true)
  const bands: { ini: number; fin: number }[] = []
  let cursor = H_INI * 60
  for (const t of tramos) {
    if (t.iniMin > cursor) bands.push({ ini: cursor, fin: t.iniMin })
    cursor = Math.max(cursor, t.finMin)
  }
  if (cursor < H_FIN * 60) bands.push({ ini: cursor, fin: H_FIN * 60 })
  return bands
}

// Parte un intervalo [start,end] en segmentos por dia visible (clip a 07:00-17:00).
function segmentosPorDia(startISO: string, endISO: string, dias: Date[]) {
  const s = new Date(startISO), e = new Date(endISO)
  const segs: { idx: number; ini: number; fin: number }[] = []
  dias.forEach((day, idx) => {
    const dayIni = new Date(day); dayIni.setHours(H_INI, 0, 0, 0)
    const dayFin = new Date(day); dayFin.setHours(H_FIN, 0, 0, 0)
    // v2.89: con jornada especial la barra se corta donde cierra la planta (y
    // arranca donde abre). Si algo empezó o terminó DE VERDAD fuera de la franja
    // ese día, se dibuja igual: no se esconde un hecho.
    const esp = jornadaEspecialDe(day)
    if (esp) {
      const abre = new Date(day); abre.setHours(0, esp.iniMin, 0, 0)
      const cierra = new Date(day); cierra.setHours(0, esp.finMin, 0, 0)
      const fuera = (x: Date) => mismaFecha(x, day) && (x > cierra || x < abre)
      if (!fuera(s) && !fuera(e)) { dayIni.setTime(Math.max(+dayIni, +abre)); dayFin.setTime(Math.min(+dayFin, +cierra)) }
    }
    const segIni = s > dayIni ? s : dayIni
    const segFin = e < dayFin ? e : dayFin
    if (segFin.getTime() - segIni.getTime() > 60000) {
      segs.push({ idx, ini: minClock(segIni), fin: minClock(segFin) })
    }
  })
  return segs
}

/**
 * Instante de un ISO en ms.
 *
 * NUNCA comparar dos ISO como texto: las tablets escriben `...Z` y Supabase
 * `...+00:00`, asi que el mismo instante compara distinto y el orden sale mal.
 * Es el error que ya rompio huecos.ts, fusionarIntervalos (v2.12) y el
 * auto-shift del Gantt (v2.17).
 */
const msIso = (iso: string): number => new Date(iso).getTime()

/**
 * "vie 12/09 15:35" — día de semana + fecha + hora.
 *
 * v2.17: el tooltip de las pausas mostraba SOLO la hora (`desde 15:35`). En una
 * parada sin cerrar de 61h eso no dice nada: el planificador ve "desde las
 * 15:35" y no sabe si arrancó hoy, ayer o el viernes pasado. El día de la
 * semana va incluido a propósito: "vie" explica de un vistazo por qué la parada
 * lleva tantas horas abiertas (cruzó el fin de semana).
 */
const fechaHora = (iso: string): string => {
  const d = new Date(iso)
  const dia = d.toLocaleDateString('es-AR', { weekday: 'short', day: '2-digit', month: '2-digit' })
  return `${dia} ${hhmm(iso)}`
}

/** true si los dos instantes caen en días distintos (hora local). */
const otroDia = (a: string, b: string): boolean =>
  new Date(a).toLocaleDateString('es-AR') !== new Date(b).toLocaleDateString('es-AR')

interface Segmento { tarea: Tarea; idx: number; left: number; width: number; estimada: boolean; esInicio: boolean; plan: Plan; row: number }
// Apilado vertical de sub-filas dentro de un carril.
const FILA_TOP = 11   // offset de la 1ra fila (px)
const FILA_ALTO = 34  // alto de barra (28) + separacion (6)
const topDeFila = (row: number) => FILA_TOP + row * FILA_ALTO
interface Lane { id: string; label: string; sub?: string }
type Escala = 'semana' | 'dia'

export default function GanttOperativo({ tareas, agrupar, maquinas, operarios, nombreOperario, nombreMaquina, puedeMoverProduccion = true, soloLectura = false, onTareaClick }: {
  tareas: Tarea[]
  agrupar: 'sector' | 'operario' | 'maquina'
  maquinas: Maquina[]
  operarios: { id: string; nombre: string }[]
  nombreOperario: (id: string) => string
  nombreMaquina: (id: string) => string
  // v1.9: si es false (encargados), solo se pueden arrastrar tareas de reparacion.
  puedeMoverProduccion?: boolean
  // v1.11: modo 100% lectura (logistica): sin drag de ninguna barra.
  soloLectura?: boolean
  // v1.17: click en una barra -> abrir esa tarea en "Asignar tareas" (solo planificador).
  onTareaClick?: (t: Tarea) => void
}) {
  // ============================================================
  // v2.17 — RELOJ VIVO. Antes esto era `const ahora = new Date()` a secas: se
  // recalculaba en cada render, pero NADA disparaba un render. El Gantt solo se
  // refrescaba cuando cambiaba algo en Dexie (useLiveQuery), asi que con la
  // planta quieta la linea roja de "ahora" y toda la cascada de pendientes
  // quedaban congeladas en la hora en que se abrio el tablero.
  //
  // Es justo lo que hace que el plan deje de coincidir con la realidad: la
  // regla "una pendiente nunca arranca en el pasado" depende de que `ahora`
  // avance. AlertaMaterial.tsx ya lo resolvia asi; el Gantt nunca lo tuvo.
  //
  // 60s es suficiente: la grilla mas fina es de 1 hora, y un tick mas corto
  // recalcularia programar() sobre 1400+ tareas sin que se note en pantalla.
  // ============================================================
  // v2.60: para explicar en el tooltip qué tarea frena a una pendiente.
  const tareaPorId = useMemo(() => new Map(tareas.map((t) => [t.id, t])), [tareas])
  const [ahora, setAhora] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setAhora(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])
  const ahoraISO = ahora.toISOString()
  const [escala, setEscala] = useState<Escala>('semana')
  const [fechaSel, setFechaSel] = useState<string>(() => new Date().toLocaleDateString('en-CA'))
  const [bloque, setBloque] = useState<1 | 2 | 4>(2)
  // Turno de almuerzo activo en la vista (rota cada 15 dias por sector/linea).
  const [almuerzo, setAlmuerzo] = useState<GrupoAlmuerzo>('A')

  // v2.15 — NAVEGACIÓN TEMPORAL. 0 = semana actual, +1 = la que viene, -1 = la
  // anterior. Sirve para auditar la planificación futura: ver si a alguien le
  // falta trabajo el jueves o el viernes que viene.
  //
  // OJO: antes este memo tenía dependencias VACÍAS y llamaba a `new Date()`
  // adentro, así que la semana se calculaba una sola vez. Además del bug obvio
  // (las flechas no harían nada), había uno latente: si alguien dejaba la app
  // abierta el viernes y la miraba el lunes, seguía viendo la semana vieja.
  const [offsetSemana, setOffsetSemana] = useState(0)

  const diasSemana = useMemo(() => {
    const lun = sumarDias(lunesDeSemana(new Date()), offsetSemana * 7)
    const semana = Array.from({ length: 5 }, (_, i) => sumarDias(lun, i))
    // v2.43: la semana del último sábado del mes muestra también el sábado.
    const sab = sumarDias(lun, 5)
    return esSabadoDevolucion(sab) ? [...semana, sab] : semana
  }, [offsetSemana])
  const diaUnico = useMemo(() => new Date(`${fechaSel}T00:00:00`), [fechaSel])
  const dias = escala === 'semana' ? diasSemana : [diaUnico]
  const N = dias.length
  ajustarVentanaHoraria(dias)

  // ¿Lo que se está mirando ya pasó? Se compara el ÚLTIMO día visible contra el
  // comienzo de hoy: una semana en curso no cuenta como pasada.
  const vistaEsPasado = useMemo(() => {
    const hoy0 = new Date(); hoy0.setHours(0, 0, 0, 0)
    const ultimo = new Date(dias[dias.length - 1]); ultimo.setHours(0, 0, 0, 0)
    return ultimo.getTime() < hoy0.getTime()
  }, [dias])

  /** Mueve la vista un paso: semana completa o un día, según la escala. */
  function navegar(pasos: number) {
    if (escala === 'semana') { setOffsetSemana((v) => v + pasos); return }
    const d = new Date(`${fechaSel}T00:00:00`)
    d.setDate(d.getDate() + pasos)
    setFechaSel(d.toLocaleDateString('en-CA'))
  }

  function volverAHoy() {
    setOffsetSemana(0)
    setFechaSel(new Date().toLocaleDateString('en-CA'))
  }

  const hoyISOLocal = new Date().toLocaleDateString('en-CA')
  const enHoy = escala === 'semana' ? offsetSemana === 0 : fechaSel === hoyISOLocal

  /** Texto del período que se está viendo. */
  const etiquetaPeriodo = useMemo(() => {
    const dm = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`
    if (escala === 'dia') {
      if (fechaSel === hoyISOLocal) return 'Hoy'
      return dm(diaUnico)
    }
    if (offsetSemana === 0) return 'Esta semana'
    if (offsetSemana === 1) return 'Semana que viene'
    if (offsetSemana === -1) return 'Semana pasada'
    return `Semana del ${dm(dias[0])}`
  }, [escala, offsetSemana, fechaSel, hoyISOLocal, diaUnico, dias])

  // El drag puede reasignar de carril (cambia maquina/operario) solo en esos modos.
  const reasignable = agrupar === 'maquina' || agrupar === 'operario'

  // Carril (lane) de una tarea segun el modo de agrupacion.
  function laneDeTarea(t: Tarea): string {
    if (agrupar === 'maquina') return t.maquinaId
    if (agrupar === 'operario') return t.operarioId ?? SIN_ASIGNAR
    return t.sectorId
  }

  // CARRILES (eje Y). En maquina/operario se muestran TODOS los del catalogo
  // (aunque esten vacios) para poder soltar tareas sobre ellos. En sector, los
  // sectores presentes en las tareas.
  const lanes = useMemo<Lane[]>(() => {
    if (agrupar === 'maquina') {
      return maquinas.map((m) => ({ id: m.id, label: m.nombre, sub: sectorById(m.sectorId).nombre }))
    }
    if (agrupar === 'operario') {
      const base = operarios.map((o) => ({ id: o.id, label: o.nombre }))
      const hayHuerfanas = tareas.some((t) => !t.operarioId)
      return hayHuerfanas ? [...base, { id: SIN_ASIGNAR, label: 'Sin asignar' }] : base
    }
    const ids = [...new Set(tareas.map((t) => t.sectorId))]
    return ids.map((id) => ({ id, label: sectorById(id).nombre })).sort((a, b) => a.label.localeCompare(b.label))
  }, [agrupar, maquinas, operarios, tareas])

  // Segmentos por carril (con auto-shift por maquina). v1.16: dentro de cada
  // carril, las tareas que se SOLAPAN en el tiempo se reparten en sub-filas
  // (packing por intervalos) para que no se pisen visualmente. Esto es clave en
  // Montaje Parte Activa / Post Horno, donde varias tareas corren en paralelo.
  const { segsPorLane, filasPorLane, choquesPorTarea } = useMemo(() => {
    // v2.42: el nombre deja distinguir PERSONAS de cuentas de EQUIPO en Montaje PA.
    const plan = programar(tareas, ahoraISO, almuerzo, { nombreOperario })
    const map = new Map<string, Segmento[]>()
    const filas = new Map<string, number>()
    // v2.18: tareaId -> con qué otra tarea se pisa (solo en carriles que ya
    // llegaron a su capacidad). Se dibuja con borde rojo y se explica en el tooltip.
    const choques = new Map<string, string>()
    // Agrupar tareas por carril.
    const porLane = new Map<string, Tarea[]>()
    for (const t of tareas) { const id = laneDeTarea(t); const a = porLane.get(id) ?? []; a.push(t); porLane.set(id, a) }

    for (const [laneId, ts] of porLane) {
      const conPlan = ts.map((t) => ({ t, p: plan.get(t.id) }))
        .filter((x): x is { t: Tarea; p: Plan } => !!x.p)
        // ============================================================
        // v2.18 — SOLO LO QUE SE VE EN LA VENTANA ACTUAL.
        //
        // ESTE ERA EL BUG DE "siempre queda una tarea abajo" en bobinado. Las
        // sub-filas se repartian sobre TODAS las tareas del carril, incluidas
        // las de otras semanas, que despues el filtro por dia descartaba. Una
        // bobina terminada la semana pasada se quedaba con la fila 0 y empujaba
        // a la fila 1 a una tarea visible — que en pantalla aparecia sola,
        // abajo, sin nada al lado que explicara por que.
        //
        // No era un solapamiento: era contabilidad de filas sobre tareas que ni
        // siquiera estaban en la pantalla.
        // ============================================================
        .filter((x) => segmentosPorDia(x.p.startISO, x.p.endISO, dias).length > 0)
        // Por INSTANTE, no por texto (mismo motivo que en programacion.ts v2.17).
        .sort((a, b) => msIso(a.p.startISO) - msIso(b.p.startISO))

      // ============================================================
      // v2.17 — SE ELIMINA EL COLAPSO A UNA SOLA FILA.
      //
      // Historia: v1.17 forzaba todas las tareas de un carril de bobinado a la
      // fila 0 ("una bobinadora hace una bobina por vez, no hay paralelo").
      // v1.81 descubrio que esa premisa vale por MAQUINA y no por sector, y
      // limito el colapso a `maquinasEnLane.size <= 1`.
      //
      // Reapareceio igual. Agrupado por COLABORADOR —que es como mira Lorenzo el
      // tablero de bobinado— cada carril es una persona con una sola maquina, o
      // sea que la condicion se cumple SIEMPRE y todas sus tareas volvian a la
      // fila 0. Dos barras que se pisan se dibujaban una encima de la otra.
      //
      // La decision es sacarlo del todo, no volver a acotarlo: el packing greedy
      // de abajo YA devuelve una sola fila cuando no hay solapamiento, que es el
      // caso normal. El colapso no ahorraba nada y solo servia para ocultar
      // solapamientos reales. Si dos barras aparecen apiladas ahora, es porque
      // de verdad se pisan — y eso hay que verlo, no taparlo.
      // ============================================================
      // ============================================================
      // EL RENDER NUNCA TOPEA LAS FILAS.  (v2.19 — corrige v2.18)
      //
      // v2.18 limitaba las sub-filas a `capacidadRecurso`, que vale 1 para casi
      // todo. Resultado: el carril "Equipo Montaje PA Distribucion" —una cuenta
      // de EQUIPO que lleva 5 partes activas en paralelo— quedaba con las 5
      // barras aplastadas en el renglon 0, ilegible. Era una regresion.
      //
      // El error de fondo fue mezclar dos cosas distintas:
      //   - CAPACIDAD (cuantas tareas puede hacer de verdad un recurso) es un
      //     dato de PLANIFICACION y vive en `programar()`, que encola las
      //     pendientes segun eso;
      //   - FILAS (cuantos renglones hacen falta para que ninguna barra tape a
      //     otra) es un problema de DIBUJO y no tiene tope posible: si dos
      //     barras se pisan hay que separarlas, sí o sí.
      //
      // Con la cascada bien, un bobinador no genera solapamientos y su carril
      // sale en UNA fila solo, sin necesidad de forzarlo. Si igual aparecen dos
      // filas en bobinado es porque dos tareas YA INICIADAS se pisan de verdad
      // (alguien abrio la segunda sin cerrar la primera en la tablet): eso no se
      // tapa, se MARCA en rojo y se corrige el dato.
      // ============================================================
      // ============================================================
      // v2.25 — UNA PERSONA, UNA FILA. Las sub-filas son solo para EQUIPOS.
      //
      // Regla de planta (Lorenzo, 22/9/2026): un colaborador individual va
      // SIEMPRE en una sola línea horizontal. Apilar hacia abajo solo tiene
      // sentido en Montaje PA/PO, donde el carril es una cuenta de EQUIPO y hay
      // varias personas trabajando de verdad en paralelo.
      //
      // `capacidadRecurso` ya distingue las dos cosas: Infinity en montaje
      // (equipo), 1 en bobinado y el resto (persona). Es la misma función que usa
      // la cascada, así que el dibujo no puede contradecir al cálculo.
      //
      // LA ÚNICA EXCEPCIÓN, aceptada explícitamente: dos tareas YA INICIADAS que
      // se pisan de verdad. Eso pasó en la planta —alguien arrancó la segunda sin
      // cerrar la primera— y no se puede dibujar en una sola fila sin tapar una.
      // Ahí sí se abre la segunda fila y se marca en rojo.
      //
      // Una PENDIENTE nunca abre fila: si llegara a chocar, es que la cascada
      // falló, y taparlo con una sub-fila esconde el problema en vez de mostrarlo.
      // Se la manda a la fila 0 igual. (El solapamiento que originó todo esto era
      // justamente una pendiente; se corrigió en programacion.ts v2.25.)
      // ============================================================
      // v2.42: agrupado por COLABORADOR, una persona de Montaje PA NO es equipo:
      // va en una sola fila, como cualquier individuo. Agrupado por sector o por
      // estación el carril es la LÍNEA, y ahí sí se abren sub-filas (trabajan
      // varias personas en paralelo), igual que antes.
      const personaDeMontajePA = agrupar === 'operario'
        && conPlan.some((x) => encadenaPorPersona(x.t, nombreOperario))
      const esEquipo = conPlan.length > 0
        && conPlan.every((x) => !Number.isFinite(capacidadRecurso(x.t.sectorId)))
        && !personaDeMontajePA

      const rowDe = new Map<string, number>()
      const choque = new Map<string, string>()   // tareaId -> con quien choca
      const nombreDe = (x?: Tarea) =>
        x ? `${x.modelo}${x.nroTransformador ? ` N° ${x.nroTransformador}` : ''}` : 'otra tarea'

      if (!esEquipo) {
        // ------------------------------------------------------------
        // v2.26 — UNA PERSONA, UNA FILA. SIN EXCEPCIONES.
        //
        // Decisión de Lorenzo (22/9/2026), con la captura delante: "la doble fila
        // en bobinado tiene que desaparecer, se tienen que colar uno atrás del
        // otro". En v2.25 se permitía una segunda fila para dos tareas YA
        // INICIADAS que se pisaran de verdad; ya no.
        //
        // EL TRADE-OFF, para que quede escrito: si dos tareas iniciadas del
        // mismo colaborador se superponen en sus tiempos REALES, ahora se dibujan
        // una encima de la otra y una queda tapada. No se falsean los horarios
        // —eso rompería la coincidencia con los KPIs y con Detalle por tarea—,
        // así que la señal se conserva por otros dos lados:
        //   1) la barra queda con borde rojo y el tooltip dice con cuál choca;
        //   2) el Auditor de Tiempos la lista como `solape_operario`, con nombre
        //      del colaborador y minutos.
        // ------------------------------------------------------------
        let finFila = -Infinity
        let ultima: string | undefined
        for (const { t, p } of conPlan) {
          const ini = msIso(p.startISO)
          if (ini < finFila && ultima) {
            const otra = conPlan.find((x) => x.t.id === ultima)?.t
            choque.set(t.id, nombreDe(otra))
            choque.set(ultima, nombreDe(t))
          }
          rowDe.set(t.id, 0)
          finFila = Math.max(finFila, msIso(p.endISO))
          ultima = t.id
        }
        filas.set(laneId, 1)
      } else {
        // ------------------------------------------------------------
        // EQUIPOS (Montaje PA/PO): el paralelismo es real —varias personas sobre
        // la misma línea— así que acá SÍ se abren las filas que hagan falta.
        // Packing greedy: cada tarea va a la 1ra sub-fila libre.
        // ------------------------------------------------------------
        const finDeFila: number[] = []
        for (const { t, p } of conPlan) {
          const ini = msIso(p.startISO)
          let r = finDeFila.findIndex((f) => f <= ini)
          if (r === -1) { r = finDeFila.length; finDeFila.push(msIso(p.endISO)) }
          else finDeFila[r] = msIso(p.endISO)
          rowDe.set(t.id, r)
        }
        filas.set(laneId, Math.max(1, finDeFila.length))
      }
      for (const [id, con] of choque) choques.set(id, con)

      const arr: Segmento[] = []
      for (const { t, p } of conPlan) {
        const segs = segmentosPorDia(p.startISO, p.endISO, dias)
        if (segs.length === 0) continue
        const startD = new Date(p.startISO)
        const row = rowDe.get(t.id) ?? 0
        for (const sg of segs) {
          const left = ((sg.idx + (sg.ini - H_INI * 60) / DAY_MIN) / N) * 100
          const width = Math.max(0.6, ((sg.fin - sg.ini) / DAY_MIN / N) * 100)
          const esInicio = mismaFecha(dias[sg.idx], startD) && sg.ini === minClock(startD)
          arr.push({ tarea: t, idx: sg.idx, left, width, estimada: p.estimada, esInicio, plan: p, row })
        }
      }
      map.set(laneId, arr)
    }
    return { segsPorLane: map, filasPorLane: filas, choquesPorTarea: choques }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tareas, agrupar, ahoraISO, dias, N, almuerzo, nombreOperario])

  // ============================================================
  // Drag & Drop 2D: X = inicioPlanificado (hora/fecha), Y = carril (maquina u
  // operario). Se usa un "fantasma" flotante que sigue al cursor; al soltar se
  // resuelve el carril destino con elementFromPoint (data-lane-id) y el instante
  // con el bounding box de ese track. Persiste en Dexie (guardarTarea) y el
  // auto-shift reordena las tareas subsiguientes del carril en el proximo render.
  // ============================================================
  const dragRef = useRef<{ tarea: Tarea; grabPx: number } | null>(null)
  // v1.17: marca si hubo arrastre real (movimiento), para NO disparar el click de
  // navegacion cuando el usuario solo reprogramo una barra.
  const dragMovedRef = useRef(false)
  const [ghost, setGhost] = useState<{ id: string; x: number; y: number; w: number; label: string } | null>(null)

  function instanteDesdeFraccion(frac: number): Date {
    const fN = Math.max(0, Math.min(0.9999, frac)) * N
    const dayIdx = Math.min(N - 1, Math.max(0, Math.floor(fN)))
    const within = fN - dayIdx
    const minDia = H_INI * 60 + within * DAY_MIN
    const d = new Date(dias[dayIdx]); d.setHours(0, 0, 0, 0); d.setMinutes(Math.round(minDia))
    return d
  }

  function iniciarArrastre(e: ReactPointerEvent<HTMLDivElement>, b: Segmento) {
    if (b.tarea.estado !== 'pendiente' || !b.esInicio) return // solo tareas pendientes
    // v2.15: mirando una semana que ya pasó, el Gantt es de SOLO LECTURA. Soltar
    // una barra ahí la reprogramaría en una fecha vencida (el clamp la empujaría
    // a "ahora", moviéndola de día sin que nadie lo pidiera). Navegar para
    // auditar el pasado no debería poder cambiar el futuro por accidente.
    if (vistaEsPasado) return
    e.preventDefault()
    const track = e.currentTarget.parentElement as HTMLElement
    const rect = track.getBoundingClientRect()
    const barLeftPx = (b.left / 100) * rect.width
    const barWpx = Math.max(60, (b.width / 100) * rect.width)
    // offset del cursor respecto del borde izquierdo de la barra (precision en X)
    const grabPx = e.clientX - (rect.left + barLeftPx)
    dragRef.current = { tarea: b.tarea, grabPx }
    dragMovedRef.current = false
    setGhost({ id: b.tarea.id, x: e.clientX, y: e.clientY, w: barWpx, label: b.tarea.modelo })

    const onMove = (ev: PointerEvent) => { dragMovedRef.current = true; setGhost((g) => (g ? { ...g, x: ev.clientX, y: ev.clientY } : g)) }
    const onUp = async (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      const s = dragRef.current
      dragRef.current = null
      if (!s) { setGhost(null); return }

      // Carril destino (eje Y) por la celda bajo el cursor.
      const el = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null
      const laneEl = el?.closest('.gantt-track') as HTMLElement | null
      if (!laneEl) { setGhost(null); return } // soltado fuera de la grilla: cancelar
      const laneId = laneEl.dataset.laneId

      // Instante (eje X) por el bounding box del track destino.
      const rect = laneEl.getBoundingClientRect()
      const leftPx = Math.max(0, Math.min(ev.clientX - s.grabPx - rect.left, rect.width))
      const frac = leftPx / rect.width
      const cand = instanteDesdeFraccion(frac)
      const nowISO = new Date().toISOString()
      let candISO = cand.toISOString()
      if (candISO < nowISO) candISO = nowISO
      const snapped = proximoInstanteLaborable(candISO, almuerzo)

      // v2.23: se actualiza `semana` (cuándo se va a hacer) pero NUNCA
      // `semanaObjetivo` (para cuándo se había pedido). Arrastrar una barra es
      // reprogramar, no renegociar el objetivo de la semana pasada.
      const patch: Partial<Tarea> = { inicioPlanificado: snapped, semana: isoWeek(new Date(snapped)) }
      if (reasignable && laneId && laneId !== SIN_ASIGNAR) {
        if (agrupar === 'maquina') {
          patch.maquinaId = laneId
          const m = maquinas.find((x) => x.id === laneId)
          if (m) patch.sectorId = m.sectorId // mover de maquina mueve el sector consistentemente
        } else if (agrupar === 'operario') {
          patch.operarioId = laneId
        }
      }
      // Sin cambios reales: evitar escritura (y el re-render asociado).
      const sinCambios = patch.inicioPlanificado === s.tarea.inicioPlanificado &&
        (patch.maquinaId ?? s.tarea.maquinaId) === s.tarea.maquinaId &&
        (patch.operarioId ?? s.tarea.operarioId) === s.tarea.operarioId
      if (sinCambios) { setGhost(null); return }

      // Persistencia inmediata en Dexie + cola de sync; el fantasma se mantiene
      // hasta consolidar para evitar el "rubber-banding" del useLiveQuery.
      await guardarTarea({ ...s.tarea, ...patch })
      setGhost(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp, { once: true })
  }

  const ahoraPct = (() => {
    const idx = dias.findIndex((d) => d.toDateString() === ahora.toDateString())
    if (idx < 0) return -1
    const cm = minClock(ahora)
    if (cm < H_INI * 60 || cm > H_FIN * 60) return -1
    return ((idx + (cm - H_INI * 60) / DAY_MIN) / N) * 100
  })()

  // v1.16: DEMORA SIN JUSTIFICAR = Tiempo Real - Tiempo Estimado (definicion
  // exacta de direccion; el Tiempo Real ya descuenta planta cerrada/almuerzo
  // pero NO las paradas). Se evalua en tareas finalizadas y en curso.
  // v1.66: NO se recalcula acá. El Gantt tenía su propia copia de esta cuenta y
  // podía contradecir al dashboard (era uno de los síntomas reportados). Ahora
  // los dos llaman a la MISMA función de kpi.ts; lo único propio del Gantt es
  // el corte: una tarea en curso se evalúa hasta AHORA.
  function demoraSinJustificarMin(t: Tarea): number {
    if (t.estado === 'finalizada') return demoraSinJustificarHasta(t, t.finReal)
    if (t.estado === 'en_proceso') return demoraSinJustificarHasta(t, ahoraISO)
    return 0 // pendiente / pausada: no se evalúa
  }

  const horas = Array.from({ length: H_FIN - H_INI }, (_, i) => H_INI + i)
  const innerStyle = escala === 'dia' ? { width: 200 + (H_FIN - H_INI) * PX_HORA[bloque] } : undefined
  const lblCol = agrupar === 'sector' ? 'Sector' : agrupar === 'maquina' ? 'Estación' : 'Colaborador'

  return (
    <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="gantt-ctrl">
        <div className="seg">
          <button className={'seg-btn' + (escala === 'semana' ? ' on' : '')} onClick={() => setEscala('semana')}>Semana</button>
          <button className={'seg-btn' + (escala === 'dia' ? ' on' : '')} onClick={() => setEscala('dia')}>Día</button>
        </div>

        {/* v2.15: navegación temporal. Funciona en las dos escalas: mueve una
            semana o un día según cuál esté activa. */}
        <div className="gantt-nav">
          <button className="btn gantt-nav-btn" onClick={() => navegar(-1)}
            title={escala === 'semana' ? 'Semana anterior' : 'Día anterior'}>◀</button>
          <span className="gantt-nav-lbl">{etiquetaPeriodo}</span>
          <button className="btn gantt-nav-btn" onClick={() => navegar(1)}
            title={escala === 'semana' ? 'Semana siguiente' : 'Día siguiente'}>▶</button>
          {/* Solo aparece cuando hay a dónde volver: un botón "Hoy" siempre
              visible en la vista de hoy no dice nada. */}
          {!enHoy && <button className="btn" onClick={volverAHoy}>Hoy</button>}
        </div>

        {vistaEsPasado && (
          <span className="estado-chip" title="Para evitar reprogramar algo en una fecha que ya pasó.">
            Solo lectura
          </span>
        )}

        {escala === 'dia' && (
          <>
            <input type="date" className="select" value={fechaSel} onChange={(e) => e.target.value && setFechaSel(e.target.value)} />
            <div className="seg" title="Zoom del eje horario">
              {([1, 2, 4] as const).map((b) => (
                <button key={b} className={'seg-btn' + (bloque === b ? ' on' : '')} onClick={() => setBloque(b)}>{b}h</button>
              ))}
            </div>
          </>
        )}
        <div className="seg" title="Turno de almuerzo (30 min) activo en la vista">
          <span className="seg-cap">Almuerzo</span>
          <button className={'seg-btn' + (almuerzo === 'A' ? ' on' : '')} onClick={() => setAlmuerzo('A')}>A · 12:00–12:30</button>
          <button className={'seg-btn' + (almuerzo === 'B' ? ' on' : '')} onClick={() => setAlmuerzo('B')}>B · 12:30–13:00</button>
        </div>
        {reasignable && <span className="meta" style={{ alignSelf: 'center' }}>Arrastrá una barra pendiente para moverla de {agrupar === 'maquina' ? 'máquina' : 'colaborador'} y horario.</span>}
      </div>

      <div className="gantt">
        <div className="gantt-inner" style={innerStyle}>
          <div className="gantt-head">
            <div className="gantt-lblcol">{lblCol}</div>
            <div className="gantt-timeline">
              {escala === 'semana'
                ? dias.map((d, i) => (
                    <div key={i} className="gantt-hcell gantt-daycell">
                      {d.toLocaleDateString('es-AR', { weekday: 'short', day: '2-digit', month: '2-digit' })}
                      {(() => { const e = jornadaEspecialDe(d); return e ? ` · hasta ${String(Math.floor(e.finMin / 60)).padStart(2, '0')}:${String(e.finMin % 60).padStart(2, '0')}` : '' })()}
                    </div>
                  ))
                : horas.map((h) => (
                    <div key={h} className="gantt-hcell">{(h - H_INI) % bloque === 0 ? `${String(h).padStart(2, '0')}:00` : ''}</div>
                  ))}
            </div>
          </div>

          {lanes.map((lane) => {
            const segs = segsPorLane.get(lane.id) ?? []
            const nTareas = new Set(segs.map((s) => s.tarea.id)).size
            // v1.16: altura del carril segun cuantas sub-filas necesito (tareas en paralelo).
            const filas = filasPorLane.get(lane.id) ?? 1
            const altoCarril = Math.max(50, topDeFila(filas - 1) + 28 + 8)
            const rowDe = new Map(segs.map((s) => [s.tarea.id, s.row]))
            return (
              <div className="gantt-row" key={lane.id} style={{ minHeight: altoCarril }}>
                <div className="gantt-rowlbl">
                  <div>{lane.label}</div>
                  <div className="sub">{lane.sub ? `${lane.sub} · ` : ''}{nTareas} tarea(s)</div>
                </div>
                <div className="gantt-track" data-lane-id={lane.id} style={{ height: altoCarril }}>
                  {dias.flatMap((day, idx) => bandasMuertasDia(day, almuerzo).map((bd, j) => {
                    const left = ((idx + (bd.ini - H_INI * 60) / DAY_MIN) / N) * 100
                    const width = ((bd.fin - bd.ini) / DAY_MIN / N) * 100
                    return <div key={`${idx}-${j}`} className="gantt-banda-muerta" style={{ left: `${left}%`, width: `${width}%` }} title="Sin producción" />
                  }))}
                  {/* v2.32: días de AUSENCIA del colaborador, en su propio carril.
                      Sin esto el hueco que deja la cascada al saltearlos se leía
                      como "no le planificaron nada", no como "no vino". Solo tiene
                      sentido agrupando por colaborador: en un carril de sector o
                      de máquina hay varias personas. */}
                  {agrupar === 'operario' && lane.id !== SIN_ASIGNAR && dias.map((day, idx) =>
                    estaAusente(lane.id, day) ? (
                      <div key={`aus-${idx}`} className="gantt-banda-ausente"
                        style={{ left: `${(idx / N) * 100}%`, width: `${(1 / N) * 100}%` }}
                        title="Ausente — cargado en Ausentismo. Sus tareas se corren al próximo día que trabaja.">
                        <span>Ausente</span>
                      </div>
                    ) : null)}
                  {escala === 'semana' && dias.slice(1).map((_, i) => (
                    <div key={`sep${i}`} className="gantt-grid-line" style={{ left: `${((i + 1) / N) * 100}%`, background: 'var(--borde)', width: 2 }} />
                  ))}
                  {escala === 'dia' && horas.filter((h) => h > H_INI && (h - H_INI) % bloque === 0).map((h) => (
                    <div key={h} className="gantt-grid-line" style={{ left: `${((h - H_INI) * 60 / DAY_MIN) * 100}%` }} />
                  ))}
                  {ahoraPct >= 0 && ahoraPct <= 100 && (
                    <div className="gantt-grid-line" style={{ left: `${ahoraPct}%`, background: 'var(--rojo)', width: 2 }} />
                  )}
                  {segs.map((b, i) => {
                    // v1.9: encargados solo reparaciones. v1.11: logistica = sin drag.
                    const arrastrable = !soloLectura && b.tarea.estado === 'pendiente' && b.esInicio
                      && (puedeMoverProduccion || b.tarea.tipo === 'reparacion')
                    const dragging = ghost?.id === b.tarea.id && b.esInicio
                    // v1.45: la recuperacion es fraccional (30/60), no un booleano.
                    const recupMin = minutosRecupTarea(b.tarea)
                    const recup = recupMin > 0
                    const reparacion = b.tarea.tipo === 'reparacion'
                    // Etiqueta principal = SEMIELABORADO completo (nombre del maestro
                    // de articulos: incluye potencia/tension, fase y material).
                    // Fallback al modelo si la tarea no tiene semielaborado asignado.
                    const comp = componentePorCodigo(b.tarea.componenteCodigo)
                    const etiqueta = nombreSemielaborado(b.tarea, comp?.descripcion)
                    const semiTxt = etiqueta
                    // v2.18: se pisa con otra tarea del mismo recurso y el carril
                    // ya está en su capacidad. Es dato mal cargado, no un problema
                    // de dibujo: se marca en rojo y el tooltip dice con cuál.
                    const choqueCon = choquesPorTarea.get(b.tarea.id)
                    return (
                      <div
                        key={b.tarea.id + '-' + b.idx + '-' + i}
                        className={'gantt-bar' + (arrastrable ? ' arrastrable' : '') + (recup ? ' recup' : '') + (reparacion ? ' reparacion' : '') + (choqueCon ? ' choque' : '') + (onTareaClick ? ' clickable' : '')}
                        onPointerDown={arrastrable ? (e) => iniciarArrastre(e, b) : undefined}
                        onClick={onTareaClick ? () => {
                          // Si vino de un arrastre real, no navegar (y resetear la marca).
                          if (dragMovedRef.current) { dragMovedRef.current = false; return }
                          onTareaClick(b.tarea)
                        } : undefined}
                        style={{
                          left: `${b.left}%`, width: `${b.width}%`, top: topDeFila(b.row),
                          backgroundColor: reparacion ? 'var(--reparacion)' : COLOR[b.tarea.estado],
                          opacity: dragging ? 0.3 : b.estimada ? 0.55 : 1,
                          border: b.estimada ? '1px dashed rgba(255,255,255,.5)' : 'none',
                          color: b.tarea.estado === 'pausada' && !reparacion ? '#1a1206' : '#fff',
                        }}
                        title={`${choqueCon ? `⚠ SE PISA CON: ${choqueCon} — este colaborador no puede tener dos tareas a la vez; hay que corregir los horarios.\n\n` : ''}${reparacion ? '🔧 REPARACIÓN · ' : ''}Semielaborado: ${semiTxt}\nModelo: ${b.tarea.modelo}${
                          /* v2.29: la planificadora usa "N° transformador" también para
                             dejar observaciones. Si está vacío no se muestra la línea. */
                          b.tarea.nroTransformador?.trim() ? `\nN° Trafo / Obs: ${b.tarea.nroTransformador.trim()}` : ''
                        }\n${b.tarea.estado} · ${nombreMaquina(b.tarea.maquinaId)} · ${b.tarea.operarioId ? nombreOperario(b.tarea.operarioId) : 'sin colaborador'} · ${rangoFechaHora(b.plan.startISO, b.plan.endISO)} · ${fmtDur(b.tarea.tiempoEstandarMin)}${
                          /* v2.54: tarea abierta → el fin es PROYECTADO e incluye las pausas. */
                          b.plan.restanteMin !== undefined ? `\nTrabajado: ${fmtDur(b.plan.trabajadoMin ?? 0)} · falta ${fmtDur(b.plan.restanteMin)} · fin proyectado (suma las pausas)` : ''
                        }${
                          /* v2.60: pendiente que NO arranca ya → por qué arranca acá. */
                          b.plan.motivo && b.plan.motivo.tipo !== 'ahora' || b.plan.motivo?.ausencias?.length
                            ? `\n¿Por qué arranca acá? ${describirMotivo(b.plan.motivo, (id) => tareaPorId.get(id), (id) => (id ? nombreOperario(id) : ''))}`
                            : ''
                        }${reparacion ? ' · no productivo (excluido del OEE)' : ''}${recup ? ` · recuperación +${recupMin}m` : ''}${arrastrable ? ' · arrastrá para reprogramar' : ''}${resumenParadas(b.tarea)}`}
                      >
                        {reparacion && b.esInicio && <span className="gantt-rep-tag">🔧</span>}
                        {recup && b.esInicio && <span className="gantt-recup-tag">⏱+{recupMin === 60 ? '1h' : `${recupMin}m`}</span>}
                        <span className="gantt-bar-txt">{etiqueta}</span>
                      </div>
                    )
                  })}
                  {/* Sub-bloques de PAUSA sobre la barra, en su tramo real.
                      v1.66: se dibujan TODAS —incluidas las no productivas
                      (almuerzo) y las que quedaron SIN CERRAR—, cada una con su
                      trama. Antes solo se veían las productivas cerradas, así que
                      la barra mentía: parecía trabajo continuo. */}
                  {[...new Map(segs.map((s) => [s.tarea.id, s.tarea])).values()].flatMap((t) =>
                    desglosePausas(t, ahoraISO).flatMap((x: TramoPausa, k: number) =>
                      segmentosPorDia(x.inicio, x.fin, dias).map((sg, j) => {
                        const left = ((sg.idx + (sg.ini - H_INI * 60) / DAY_MIN) / N) * 100
                        const width = Math.max(0.4, ((sg.fin - sg.ini) / DAY_MIN / N) * 100)
                        const cls = 'gantt-parada-sub'
                          + (x.productiva ? '' : ' no-productiva')
                          + (x.abierta ? ' abierta' : '')
                        const detalle = x.productiva
                          ? 'demora justificada'
                          : 'no cuenta como demora (se descuenta del tiempo real)'
                        return (
                          <div
                            key={`par-${t.id}-${k}-${j}`}
                            className={cls}
                            style={{ left: `${left}%`, width: `${width}%`, top: topDeFila(rowDe.get(t.id) ?? 0) }}
                            // v2.17: con FECHA, no solo la hora. Una parada sin
                            // cerrar puede llevar días abierta y antes el tooltip
                            // decía solo "desde 15:35". En las cerradas la fecha
                            // del fin se agrega solo si cayó en otro día, para no
                            // alargar el texto al pedo en el caso normal.
                            title={`${x.label} · ${
                              x.abierta
                                ? `abierta desde ${fechaHora(x.inicio)} · SIN CERRAR`
                                : `${fechaHora(x.inicio)} – ${otroDia(x.inicio, x.fin) ? fechaHora(x.fin) : hhmm(x.fin)}`
                            } · ${fmtDur(x.minutos)} · ${detalle}`}
                          />
                        )
                      }),
                    ),
                  )}
                  {/* v1.66: DEMORA SIN JUSTIFICAR (negra) — REESCRITO.
                      ANTES: se pintaba un rango continuo hacia atrás desde el fin
                      y, al tener z-index mayor, TAPABA las pausas justificadas.
                      Visualmente parecía que el operario no había justificado nada
                      (era el bug reportado con las ~7h de Juan).
                      AHORA: se recorre el tramo real de la tarea de atrás hacia
                      adelante, SALTEANDO los intervalos ya cubiertos por pausas,
                      y se pinta solo el tiempo realmente no justificado. */}
                  {(() => {
                    const planDe = new Map(segs.map((s) => [s.tarea.id, s.plan]))
                    const tareasU = [...new Map(segs.map((s) => [s.tarea.id, s.tarea])).values()]
                    return tareasU.flatMap((t) => {
                      const p = planDe.get(t.id)
                      const dMin = demoraSinJustificarMin(t)
                      if (!p || dMin <= 0) return []

                      // Intervalos ocupados por pausas (de cualquier tipo): ese
                      // tiempo YA está explicado, nunca es "sin justificar".
                      const pausas = desglosePausas(t, ahoraISO)
                        .map((x) => ({ ini: new Date(x.inicio).getTime(), fin: new Date(x.fin).getTime() }))
                        .sort((a, b) => a.ini - b.ini)
                      const enPausa = (ms: number) => pausas.some((q) => ms >= q.ini && ms < q.fin)

                      // Recorrido hacia atrás en pasos de 5 min, contando SOLO
                      // minutos de planta abierta y fuera de pausa, hasta juntar dMin.
                      const PASO = 5
                      const ini = new Date(t.inicioReal ?? p.startISO).getTime()
                      let cursor = new Date(p.endISO).getTime()
                      let acumulado = 0
                      const bloques: { desde: number; hasta: number }[] = []
                      let guard = 0
                      while (acumulado < dMin && cursor > ini && guard++ < 4000) {
                        const desde = cursor - PASO * 60000
                        const medio = desde + PASO * 30000
                        const dentroDeTurno = tramosLaborables(new Date(medio), almuerzo, minutosRecupTarea(t), true)
                          .some((tr) => { const m = minClock(new Date(medio)); return m >= tr.iniMin && m < tr.finMin })
                        if (dentroDeTurno && !enPausa(medio)) {
                          acumulado += PASO
                          const ult = bloques[0]
                          if (ult && ult.desde === cursor) ult.desde = desde
                          else bloques.unshift({ desde, hasta: cursor })
                        }
                        cursor = desde
                      }

                      return bloques.flatMap((b, k) =>
                        segmentosPorDia(new Date(b.desde).toISOString(), new Date(b.hasta).toISOString(), dias).map((sg, j) => {
                          const left = ((sg.idx + (sg.ini - H_INI * 60) / DAY_MIN) / N) * 100
                          const width = Math.max(0.4, ((sg.fin - sg.ini) / DAY_MIN / N) * 100)
                          return (
                            <div
                              key={`dsj-${t.id}-${k}-${j}`}
                              className="gantt-demora-sj"
                              style={{ left: `${left}%`, width: `${width}%`, top: topDeFila(rowDe.get(t.id) ?? 0) }}
                              title={`Demora SIN justificar DENTRO de la tarea · ${fmtDur(dMin)} · tiempo por encima del estándar sin parada reportada.\nNO incluye el tiempo muerto ENTRE tareas (v2.03), que sí suma en los KPIs de Bobinado.`}
                            />
                          )
                        }),
                      )
                    })
                  })()}
                </div>
              </div>
            )
          })}
          {lanes.length === 0 && <div className="empty">Sin carriles para los filtros seleccionados.</div>}
        </div>
      </div>

      {ghost && (
        <div className="gantt-ghost" style={{ left: ghost.x, top: ghost.y, width: ghost.w }}>{ghost.label}</div>
      )}

      {/* v1.75: la leyenda se separa en BLOQUES porque mezclaba dos dimensiones
          distintas y confundía: el color de la BARRA dice cómo está la tarea
          ahora; las tramas ENCIMA de la barra cuentan qué le pasó y cuándo.
          Una misma tarea puede tener las dos cosas a la vez. */}
      <div className="legend-wrap" style={{ padding: '12px 16px' }}>
        <div className="legend-bloque">
          <span className="legend-tit">Estado de la tarea <em>(color de la barra)</em></span>
          <div className="legend">
            <span><i style={{ background: 'var(--estado-pendiente)' }} /> Planificada / pendiente</span>
            <span><i style={{ background: 'var(--estado-proceso)' }} /> En proceso</span>
            <span><i style={{ background: 'var(--estado-pausa)' }} /> Pausada AHORA</span>
            <span><i style={{ background: 'var(--estado-fin)' }} /> Finalizada</span>
            <span><i style={{ background: 'var(--reparacion)' }} /> Reparación (no productivo)</span>
          </div>
        </div>

        <div className="legend-bloque">
          <span className="legend-tit">Qué pasó dentro de la tarea <em>(tramos sobre la barra)</em></span>
          <div className="legend">
            <span><i style={{ background: 'repeating-linear-gradient(45deg,var(--rojo),var(--rojo) 3px,rgba(239,68,68,.35) 3px,rgba(239,68,68,.35) 6px)' }} /> Estuvo parada (con motivo) — demora justificada</span>
            <span><i style={{ background: 'repeating-linear-gradient(45deg,#94a3b8,#94a3b8 3px,rgba(148,163,184,.35) 3px,rgba(148,163,184,.35) 6px)' }} /> Almuerzo / pausa programada (no es demora)</span>
            <span><i style={{ background: '#000', boxShadow: 'inset 0 0 0 1px #f1f5f9' }} /> Estuvo parada SIN motivo cargado</span>
          </div>
        </div>

        <div className="legend-bloque">
          <span className="legend-tit">Referencias del calendario</span>
          <div className="legend">
            <span><i style={{ background: 'var(--rojo)', width: 3 }} /> Ahora</span>
            <span><i style={{ background: 'repeating-linear-gradient(45deg,#64748b,#64748b 4px,transparent 4px,transparent 8px)' }} /> Planta cerrada (fuera de turno)</span>
            <span><i style={{ background: 'var(--estado-proceso)', boxShadow: 'inset 4px 0 0 0 var(--naranja)' }} /> Con hora de recuperación (+30m o +1h)</span>
          </div>
        </div>
      </div>
    </div>
  )
}
