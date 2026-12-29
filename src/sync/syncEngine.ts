import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import { db } from '../db/dexie'
import { supabase, SUPABASE_HABILITADO } from '../lib/supabaseClient'
import { traerTabla, traerTodoDe, type ConsultaPaginable } from '../lib/supabaseFetch'
import type { Rol, SyncOp, Tarea, Parada, OrdenProduccion, Semielaborado, SectorId, Objetivo, TareaLogistica, SolicitudLogistica, PreparacionMaterial, LotesConsumo, Feriado, Ausencia, CorteLuz, Mensaje, MensajeLectura, TiempoEstandar, DespachoTrafo, FleteInterno, TareaLaboratorio, PlantillaRecurrente, ColaboradorEpp, EntregaEpp, SolicitudEpp, ReglaEpp } from '../types'
import type { EventoSGO, AccionSGO, AuditoriaSGO } from '../sgo/types'
import type { IndicadorSGO, MedicionIndicadorSGO } from '../sgo/indicadores'
import type { ControlProgramadoSGO, EjecucionControlSGO } from '../sgo/controles'
import { activarPonerseAlDia, desactivarPonerseAlDia, ponerseAlDiaTareas } from './ponerseAlDia'
import { traerTodoDeEstricto } from '../lib/supabaseFetch'
import { personalFromRow, personalToRow, type PersonalLogistica, type PersonalLogisticaRow } from '../logistica/personal'
import { controlCalidadFromRow, controlCalidadToRow, type ControlCalidad, type ControlCalidadRow } from '../calidad/controles'
import { registrarError } from '../lib/registroErrores'
import type { ActividadAgendaISO } from '../sgo/agendaISO'
import type { ComentarioTareaSGO, TareaSGO } from '../sgo/tareasSGO'
import { setFeriados, setAusencias, setJornadasEspeciales } from '../lib/calendario'
import { setCortesLuz } from '../lib/cortesLuz'
import { procesarColaAvisosMant } from '../mantenimiento/avisos'
import { exigirPermisoBorradoSGO, exigirPermisoGestionAgendaISO, exigirPermisoGuardarTareaSGO } from '../sgo/permisos'
import { retirarControlDeAgenda } from '../sgo/controles'
import {
  tareaFromRow, paradaFromRow, ordenFromRow, semiFromRow, maquinaFromRow, usuarioFromRow, objetivoFromRow, tareaLogFromRow, solicitudLogFromRow, feriadoFromRow, ausenciaFromRow, corteLuzFromRow, mensajeFromRow, lecturaFromRow, estandarFromRow, despachoFromRow, fleteFromRow, laboratorioFromRow, plantillaFromRow, eventoSGOFromRow, accionSGOFromRow, indicadorSGOFromRow, medicionIndicadorSGOFromRow, auditoriaSGOFromRow, controlProgramadoSGOFromRow, ejecucionControlSGOFromRow, actividadAgendaISOFromRow, tareaSGOFromRow, comentarioTareaSGOFromRow,
  colaboradorEppFromRow, entregaEppFromRow, solicitudEppFromRow, reglaEppFromRow,
  lineaRecetaFromRow, type LineaRecetaRow,
  preparacionFromRow, preparacionToRow, type PreparacionMaterialRow,
  articuloSapFromRow, type ArticuloSapRow,
  lotesConsumoFromRow, lotesConsumoToRow, ofComponentesFromRow, type LotesConsumoRow, type OfComponentesRow,
  type ColaboradorEppRow, type EntregaEppRow, type SolicitudEppRow, type ReglaEppRow,
  tareaToRow, paradaToRow, ordenToRow, semiToRow, objetivoToRow, tareaLogToRow, solicitudLogToRow, feriadoToRow, ausenciaToRow, corteLuzToRow, mensajeToRow, lecturaToRow, estandarToRow, despachoToRow, fleteToRow, laboratorioToRow, plantillaToRow, eventoSGOToRow, accionSGOToRow, indicadorSGOToRow, medicionIndicadorSGOToRow, controlProgramadoSGOToRow, ejecucionControlSGOToRow, actividadAgendaISOToRow, tareaSGOToRow, comentarioTareaSGOToRow,
  colaboradorEppToRow, entregaEppToRow, solicitudEppToRow, reglaEppToRow,
  type TareaRow, type ParadaRow, type OrdenRow, type SemiRow, type MaquinaRow, type UsuarioRow, type ObjetivoRow, type TareaLogisticaRow, type SolicitudLogisticaRow, type FeriadoRow, type AusenciaRow, type CorteLuzRow, type MensajeRow, type MensajeLecturaRow, type TiempoEstandarRow, type DespachoRow, type FleteRow, type LaboratorioRow, type PlantillaRecurrenteRow, type EventoSGORow, type AccionSGORow, type IndicadorSGORow, type MedicionIndicadorSGORow, type AuditoriaSGORow, type ControlProgramadoSGORow, type EjecucionControlSGORow, type ActividadAgendaISORow, type TareaSGORow, type ComentarioTareaSGORow,
} from './mappers'

// ============================================================
// Motor de sincronizacion BIDIRECCIONAL (Supabase <-> Dexie).
//
//  LECTURA (nube -> local):
//    - fetchInicial(): al loguear, trae el estado actual de Supabase a Dexie.
//    - Realtime: se suscribe a postgres_changes y refleja Insert/Update/Delete
//      en Dexie, asi useLiveQuery actualiza la UI sin recargar.
//
//  ESCRITURA (local -> nube), offline-first:
//    - Cada cambio se escribe primero en Dexie y se encola en syncQueue.
//    - Cuando hay red, la cola se vacia contra Supabase (con mapeo a snake_case).
//
//  Supabase es la FUENTE DE VERDAD; Dexie es el espejo reactivo local.
//  Si no hay credenciales (.env), opera en modo demo local (sin salida de red).
// ============================================================

const BACKEND_ACTIVO = SUPABASE_HABILITADO

type Listener = (estado: EstadoSync) => void
export interface EstadoSync {
  online: boolean
  pendientes: number
  ultimaSync?: string
  backendActivo: boolean
  sincronizando: boolean
  errores?: number         // v1.18: ops descartadas por error (no bloquean la cola)
  sesionInvalida?: boolean // v1.18: sesion vencida sin poder renovar -> re-login
}

let listeners: Listener[] = []
let estado: EstadoSync = {
  online: navigator.onLine, pendientes: 0, backendActivo: BACKEND_ACTIVO, sincronizando: false,
}

function emit() { for (const l of listeners) l(estado) }
export function onSync(l: Listener): () => void {
  listeners.push(l)
  l(estado)
  return () => { listeners = listeners.filter((x) => x !== l) }
}

async function refreshPendientes() {
  // Pendientes REALES = sin sincronizar y sin error definitivo (esas quedan parkeadas).
  const ops = await db.syncQueue.toArray()
  const pendientes = ops.filter((op) => !op.sincronizado && !op.errorSync).length
  const errores = ops.filter((op) => !!op.errorSync).length
  estado = { ...estado, pendientes, errores, online: navigator.onLine }
  emit()
}

// Clasifica un error de sync (v1.71).
//   'red'   -> no se llegó al servidor. NO cuenta como intento: el trabajo del
//              operario NUNCA se descarta por falta de señal.
//   'retry' -> se llegó al servidor pero falló algo transitorio (sesión, 5xx,
//              429) o una clave foránea: el "padre" puede llegar después, así
//              que se reintenta.
//   'fatal' -> definitivo (RLS, columna inexistente, dato inválido). Reintentar
//              el mismo payload nunca va a funcionar.
export type ClaseError = 'red' | 'retry' | 'fatal'

const RX_RED = /failed to fetch|networkerror|network request failed|load failed|err_internet|err_network|err_connection|timeout|aborted|socket/i
const RX_TRANSITORIO = /jwt|token|expired|refresh|temporarily|503|502|504|500|429|rate limit|conflict|deadlock/i
// Clave foránea: la fila padre todavía no llegó (ej. la parada antes que su
// tarea). Es transitorio por definición: hay que esperar y reintentar.
const RX_FK = /foreign key|violates foreign key constraint|23503/i

function clasificarErrorSync(msg: string): ClaseError {
  if (RX_RED.test(msg)) return 'red'
  if (RX_FK.test(msg) || RX_TRANSITORIO.test(msg)) return 'retry'
  return 'fatal'
}

// ¿El error es por falta de red (transitorio)?
function esErrorDeRed(e: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true
  const msg = e instanceof Error ? e.message : String(e)
  return /failed to fetch|networkerror|network request failed|load failed|fetch/i.test(msg)
}

// v1.18: asegura sesion de Supabase valida antes de vaciar la cola. Renueva el
// token si esta por vencer. Devuelve false si no hay sesion o no se pudo renovar.
async function asegurarSesion(): Promise<boolean> {
  if (!supabase) return true // modo demo (sin backend)
  try {
    const { data } = await supabase.auth.getSession()
    if (!data.session) return false
    const expMs = (data.session.expires_at ?? 0) * 1000
    if (expMs && expMs - Date.now() < 120000) { // vence en < 2 min -> renovar ya
      const { error } = await supabase.auth.refreshSession()
      if (error) return false
    }
    return true
  } catch {
    return false
  }
}

// v1.17: vuelca los feriados de Dexie al motor de calendario (afecta Gantt,
// auto-shift, tiempo neto y KPIs en toda la app). Se llama al cargar y al cambiar.
export async function recargarFeriadosCalendario(): Promise<void> {
  const fs = await db.feriados.toArray()
  // v2.89: una jornada especial NO es un día cerrado: va en su propio registro.
  setFeriados(fs.filter((f) => !f.esJornadaReducida).map((f) => f.fecha))
  setJornadasEspeciales(fs.filter((f) => f.esJornadaReducida).map((f) => ({ fecha: f.fecha, desde: f.horaDesde, hasta: f.horaHasta })))
}

// v2.04: vuelca las ausencias de Dexie al motor de calendario. Es el equivalente
// PERSONAL de recargarFeriadosCalendario: cada colaborador tiene su set de dias
// cerrados. Afecta Tiempo Real, demoras y huecos de Bobinado de SUS tareas.
export async function recargarAusenciasCalendario(): Promise<void> {
  const rows = await db.ausencias.toArray()
  const porUsuario = new Map<string, Set<string>>()
  for (const a of rows) {
    const set = porUsuario.get(a.usuarioId) ?? new Set<string>()
    set.add(a.fecha)
    porUsuario.set(a.usuarioId, set)
  }
  setAusencias(porUsuario)
}


// ============================================================
// LECTURA: fetch inicial (nube -> Dexie)
// ============================================================
// La paginación vive en lib/supabaseFetch.ts para que TODOS los módulos usen la
// misma (mantenimiento, SGO, laboratorio...). Ver el porqué en ese archivo.
async function traerTodo<T>(tabla: string): Promise<{ data: T[] | null }> {
  return { data: await traerTabla<T>(tabla) }
}

// ============================================================
// VENTANA DE SINCRONIZACIÓN (v1.72)
//
// PROBLEMA A FUTURO: cada tablet espeja TODAS las tareas y paradas de la
// historia. Con 2000 transformadores/año eso crece sin techo y un día la tablet
// tarda demasiado en abrir.
//
// SOLUCIÓN: la TABLET del operario solo necesita su trabajo reciente. Se le
// traen las tareas de los últimos 90 días MÁS todas las que sigan abiertas sin
// importar la antigüedad (una tarea pendiente de hace 6 meses tiene que
// aparecer igual). El resto de los roles —planificación, gerencia, logística,
// despacho, laboratorio— siguen bajando TODO, porque sus tableros comparan
// contra el mes anterior y el acumulado anual.
//
// Si `ventanaDias` es null el comportamiento es EXACTAMENTE el de antes.
// ============================================================
const VENTANA_OPERARIO_DIAS = 90

export function ventanaDiasPara(rol?: Rol): number | null {
  return rol === 'operario' ? VENTANA_OPERARIO_DIAS : null
}

/** Paradas de un conjunto de tareas, pedidas de a tandas para no armar una URL
 *  gigante. Se traen POR ID (no por fecha) para no perder nunca la parada de una
 *  tarea vieja que sigue abierta. */
async function traerParadasDe(ids: string[]): Promise<ParadaRow[]> {
  if (!supabase || ids.length === 0) return []
  const sb = supabase
  const TANDA = 200
  const out: ParadaRow[] = []
  for (let i = 0; i < ids.length; i += TANDA) {
    const lote = ids.slice(i, i + TANDA)
    const filas = await traerTodoDe<ParadaRow>('paradas', () =>
      sb.from('paradas').select('*').in('tarea_id', lote).order('id') as unknown as ConsultaPaginable<ParadaRow>)
    out.push(...filas)
  }
  return out
}

export async function fetchInicial(rol?: Rol): Promise<'ok' | 'sin_sesion' | 'error'> {
  if (!supabase) return 'error'
  // v2.65: SIN SESIÓN VÁLIDA NO SE LIMPIA EL ESPEJO. Como anónimo la RLS
  // devuelve todo vacío y sin error: esto vaciaba la tablet y la dejaba vacía
  // hasta volver a iniciar sesión. Mejor conservar lo que tiene.
  try {
    const { data: ses, error: errSes } = await supabase.auth.getSession()
    if (errSes || !ses?.session) { console.warn('[sync] sin sesión válida: no se descarga ni se limpia el espejo'); return 'sin_sesion' }
  } catch { return 'sin_sesion' }
  estado = { ...estado, sincronizando: true }; emit()
  try {
    // Espejo limpio: borramos las tablas reflejadas (no la cola de sync) para que
    // no queden restos de datos demo (ids text) mezclados con los uuid de Supabase.
    await Promise.all([
      db.maquinas.clear(), db.usuarios.clear(), db.ordenes.clear(),
      db.semielaborados.clear(), db.objetivos.clear(), // v2.65: `tareas` se limpia recién cuando llegan (ver abajo)
      db.tareasLogistica.clear(), db.solicitudesLogistica.clear(), db.feriados.clear(), db.ausencias.clear(), db.cortesLuz.clear(),
      db.mensajes.clear(), db.mensajesLectura.clear(), db.estandares.clear(), db.despachos.clear(), db.fletes.clear(), db.laboratorio.clear(),
      db.plantillasRecurrentes.clear(), db.datosTecnicos.clear(),
      db.colaboradoresEpp.clear(), db.entregasEpp.clear(), db.solicitudesEpp.clear(), db.reglasEpp.clear(),
      db.materialesReceta.clear(), db.preparacionesMaterial.clear(), db.articulosSap.clear(),
      db.ofComponentes.clear(), db.lotesConsumo.clear(),
    ])

    // ---- TAREAS + PARADAS (las únicas que se acotan por ventana) ----
    // Se piden aparte porque las paradas dependen de qué tareas se trajeron.
    const dias = ventanaDiasPara(rol)
    const sb = supabase
    // ============================================================
    // v2.65 — SI LAS TAREAS NO LLEGAN, EL EQUIPO CONSERVA LAS QUE TENÍA.
    // Antes se vaciaba la tabla local ANTES de pedir las tareas, y si la consulta
    // fallaba (caso real: "statement timeout" en la tablet de mazza.alexander)
    // el equipo quedaba con 0 tareas hasta el próximo inicio de sesión. Ahora se
    // piden con una consulta estricta (null = falló) y recién si llegan enteras
    // se reemplaza el espejo. Si no, queda lo anterior y la puesta al día
    // periódica vuelve a intentar.
    // ============================================================
    let tareasRows: TareaRow[] | null
    if (dias == null) {
      tareasRows = await traerTodoDeEstricto<TareaRow>('tareas', () =>
        sb.from('tareas').select('*').order('id') as unknown as ConsultaPaginable<TareaRow>)
    } else {
      // Tablet: últimos N días + TODO lo que siga abierto (sin importar antigüedad).
      const corte = new Date(Date.now() - dias * 86400000).toISOString()
      tareasRows = await traerTodoDeEstricto<TareaRow>('tareas', () =>
        sb.from('tareas').select('*')
          .or(`estado.neq.finalizada,inicio_real.gte.${corte},inicio_planificado.gte.${corte}`)
          .order('id') as unknown as ConsultaPaginable<TareaRow>)
    }
    // Las paradas se traen POR ID DE TAREA: así nunca se pierde la parada de una
    // tarea vieja que sigue abierta (fue la causa del bug de "justificada = 0").
    const paradasRows = !tareasRows ? []
      : dias == null
        ? await traerTabla<ParadaRow>('paradas')
        : await traerParadasDe(tareasRows.map((t) => t.id))

    // v2.71 — equipo de logística. Consulta ESTRICTA (null = falló): si no
    // llega, el equipo conserva la lista que tenía en vez de quedarse con la
    // de respaldo del código (que todavía tiene gente que ya no está).
    // Se lanza acá y se espera más abajo: corre en paralelo con el resto.
    const personalLogP = traerTodoDeEstricto<PersonalLogisticaRow>('logistica_personal', () =>
      sb.from('logistica_personal').select('*').order('id') as unknown as ConsultaPaginable<PersonalLogisticaRow>, 1)
    // v2.80 — controles de calidad. La tablet del operario no los baja: solo
    // los escribe (al finalizar). Los leen encargados, planificación y Despacho.
    // v2.84: el operario sí baja las tarjetas de Identificación de bobina de los
    // últimos 60 días: el de AT tiene que elegir la que dejó BT, y su tablet
    // tiene que saber cuáles ya cargó.
    const corteBobinas = new Date(Date.now() - 60 * 86400000).toISOString()
    const controlesCalidadP = rol === 'operario'
      ? traerTodoDeEstricto<ControlCalidadRow>('controles_calidad', () =>
          sb.from('controles_calidad').select('*').eq('formulario', 'ident_bobina').gte('actualizado_en', corteBobinas)
            .order('id') as unknown as ConsultaPaginable<ControlCalidadRow>, 1)
      : traerTodoDeEstricto<ControlCalidadRow>('controles_calidad', () =>
          sb.from('controles_calidad').select('*').order('id') as unknown as ConsultaPaginable<ControlCalidadRow>, 1)

    const [maqs, usrs, uss, ords, semis, objs, tlog, slog, fers, auss, cortes, msgs, lects, ests, desp, flts, labs, plts, eventosSgo, accionesSgo, indicadoresSgo, medicionesSgo, auditoriaSgo, controlesSgo, ejecucionesSgo, agendaIso, tareasSgo, comentariosTareasSgo, dtec, eppCol, eppEnt, eppSol, eppReg, recetas, preps, artsSap, ofsComp, lotesCons] = await Promise.all([
      traerTodo('maquinas'),
      supabase.from('usuarios').select('id, nombre, usuario, rol, grupo_nomina, activo'),
      supabase.from('usuario_sectores').select('usuario_id, sector_id'),
      traerTodo('ordenes'),
      traerTodo('semielaborados'),
      traerTodo('objetivos'),
      traerTodo('tareas_logistica'),
      traerTodo('solicitudes_logistica'),
      traerTodo('feriados'),
      traerTodo('ausencias'),
      traerTodo('cortes_luz'),
      traerTodo('mensajes'),
      traerTodo('mensajes_lectura'),
      traerTodo('tiempos_estandar'),
      traerTodo('despachos'),
      traerTodo('fletes_internos'),
      traerTodo('laboratorio'),
      traerTodo('plantillas_recurrentes'),
      traerTodo('sgo_eventos'),
      traerTodo('sgo_acciones'),
      traerTodo('sgo_indicadores'),
      traerTodo('sgo_indicador_mediciones'),
      supabase.from('sgo_auditoria').select('*').order('creado_en', { ascending: false }).limit(1000),
      traerTodo('sgo_controles_programados'),
      supabase.from('sgo_control_ejecuciones').select('*').order('ejecutado_en', { ascending: false }).limit(2000),
      traerTodo('sgo_agenda_iso'),
      traerTodo('sgo_tareas'),
      traerTodo('sgo_tarea_comentarios'),
      traerTodo('datos_tecnicos'),
      traerTodo('epp_colaboradores'),
      traerTodo('epp_entregas'),
      traerTodo('epp_solicitudes'),
      traerTodo('epp_reglas'),
      // v2.57: recetas de SAP solo de los artículos con OF vigente (~400 filas,
      // no las 20.000 de la tabla). Si la vista no existe todavía (SQL v2.57
      // sin correr), traerTabla avisa por consola y devuelve vacío: no rompe.
      traerTodo('v_receta_materiales'),
      // v2.58: estado de preparación/entrega de materiales (sin la tabla: vacío, no rompe).
      traerTodo('preparaciones_material'),
      // v2.70: artículos de las OF de SAP vigentes (maneja lote). Sin la vista: vacío, no rompe.
      traerTodo('v_articulos_sap_vigentes'),
      // v2.93: componentes manuales con lote y lotes cargados (sin el SQL: vacío, no rompe).
      traerTodo('sap_of_componentes'),
      traerTodoDe<LotesConsumoRow>('lotes_consumo', () =>
        sb.from('lotes_consumo').select('*').gte('actualizado_en', new Date(Date.now() - 90 * 86400000).toISOString())
          .order('id') as unknown as ConsultaPaginable<LotesConsumoRow>),
    ])

    // Maquinas
    if (maqs.data) await db.maquinas.bulkPut((maqs.data as MaquinaRow[]).map(maquinaFromRow))

    // Usuarios (+ sus sectores N:N)
    if (usrs.data) {
      const porUsuario = new Map<string, SectorId[]>()
      for (const r of (uss.data ?? []) as { usuario_id: string; sector_id: string }[]) {
        const arr = porUsuario.get(r.usuario_id) ?? []
        arr.push(r.sector_id as SectorId)
        porUsuario.set(r.usuario_id, arr)
      }
      await db.usuarios.bulkPut(
        (usrs.data as UsuarioRow[]).map((r) => usuarioFromRow(r, porUsuario.get(r.id) ?? [])),
      )
    }

    // Ordenes
    if (ords.data) await db.ordenes.bulkPut((ords.data as OrdenRow[]).map(ordenFromRow))

    // v2.57: recetas de SAP (materiales de cada tarea, solo lectura)
    if (recetas.data) await db.materialesReceta.bulkPut((recetas.data as LineaRecetaRow[]).map(lineaRecetaFromRow))
    if (preps.data) await db.preparacionesMaterial.bulkPut((preps.data as PreparacionMaterialRow[]).map(preparacionFromRow))
    if (ofsComp.data) await db.ofComponentes.bulkPut((ofsComp.data as OfComponentesRow[]).map(ofComponentesFromRow))
    await db.lotesConsumo.bulkPut(lotesCons.map(lotesConsumoFromRow))
    if (artsSap.data) await db.articulosSap.bulkPut((artsSap.data as ArticuloSapRow[]).map(articuloSapFromRow))

    // Semielaborados
    if (semis.data) await db.semielaborados.bulkPut((semis.data as SemiRow[]).map(semiFromRow))

    // Objetivos mensuales (ANDON)
    if (objs.data) await db.objetivos.bulkPut((objs.data as ObjetivoRow[]).map(objetivoFromRow))

    // Tiempos estandar dinamicos
    if (ests.data) await db.estandares.bulkPut((ests.data as TiempoEstandarRow[]).map(estandarFromRow))

    // Despacho y embalaje
    if (desp.data) await db.despachos.bulkPut((desp.data as DespachoRow[]).map(despachoFromRow))

    // Fletes / viajes internos
    if (flts.data) await db.fletes.bulkPut((flts.data as FleteRow[]).map(fleteFromRow))

    // Laboratorio (cola de ensayos)
    if (labs.data) await db.laboratorio.bulkPut((labs.data as LaboratorioRow[]).map(laboratorioFromRow))

    // Plantillas de tareas recurrentes
    if (plts.data) await db.plantillasRecurrentes.bulkPut((plts.data as PlantillaRecurrenteRow[]).map(plantillaFromRow))

    // v1.49: maestro de datos técnicos (solo lectura; la app nunca lo escribe).
    // Se guarda tal cual viene: los encabezados los define la planilla migrada.
    // Si la tabla todavía no existe en Supabase, `error` viene seteado y se ignora.
    // v1.83 — EPP. Tablas chicas (una fila por entrega), bajan enteras.
    if (eppCol.data) await db.colaboradoresEpp.bulkPut((eppCol.data as ColaboradorEppRow[]).map(colaboradorEppFromRow))
    if (eppEnt.data) await db.entregasEpp.bulkPut((eppEnt.data as EntregaEppRow[]).map(entregaEppFromRow))
    if (eppSol.data) await db.solicitudesEpp.bulkPut((eppSol.data as SolicitudEppRow[]).map(solicitudEppFromRow))
    if (eppReg.data) await db.reglasEpp.bulkPut((eppReg.data as ReglaEppRow[]).map(reglaEppFromRow))

    const personalLog = await personalLogP
    if (personalLog) {
      await db.personalLogistica.clear()
      await db.personalLogistica.bulkPut(personalLog.map(personalFromRow))
    }
    // Sin clear: un control recién completado que todavía no subió no se pierde.
    const controlesCalidad = await controlesCalidadP
    if (controlesCalidad) await db.controlesCalidad.bulkPut(controlesCalidad.map(controlCalidadFromRow))

    if (dtec.data) {
      const filas = (dtec.data as Record<string, unknown>[]).map((f, i) => ({
        ...f,
        id: String(f.id ?? f.ID ?? f.modelo ?? f.MODELO ?? i),
      }))
      await db.datosTecnicos.bulkPut(filas)
    }

    // Las tablas SGO se reemplazan solamente cuando su consulta respondió bien.
    // Así una migración faltante o un error de RLS no borra el espejo offline.
    if (eventosSgo.data) { await db.eventosSGO.clear(); await db.eventosSGO.bulkPut((eventosSgo.data as EventoSGORow[]).map(eventoSGOFromRow)) }
    if (accionesSgo.data) { await db.accionesSGO.clear(); await db.accionesSGO.bulkPut((accionesSgo.data as AccionSGORow[]).map(accionSGOFromRow)) }
    if (indicadoresSgo.data) { await db.indicadoresSGO.clear(); await db.indicadoresSGO.bulkPut((indicadoresSgo.data as IndicadorSGORow[]).map(indicadorSGOFromRow)) }
    if (medicionesSgo.data) { await db.medicionesIndicadoresSGO.clear(); await db.medicionesIndicadoresSGO.bulkPut((medicionesSgo.data as MedicionIndicadorSGORow[]).map(medicionIndicadorSGOFromRow)) }
    if (auditoriaSgo.data) { await db.auditoriaSGO.clear(); await db.auditoriaSGO.bulkPut((auditoriaSgo.data as AuditoriaSGORow[]).map(auditoriaSGOFromRow)) }
    if (controlesSgo.data) { await db.controlesProgramadosSGO.clear(); await db.controlesProgramadosSGO.bulkPut((controlesSgo.data as ControlProgramadoSGORow[]).map(controlProgramadoSGOFromRow)) }
    if (ejecucionesSgo.data) { await db.ejecucionesControlesSGO.clear(); await db.ejecucionesControlesSGO.bulkPut((ejecucionesSgo.data as EjecucionControlSGORow[]).map(ejecucionControlSGOFromRow)) }
    if (agendaIso.data) { await db.agendaISO.clear(); await db.agendaISO.bulkPut((agendaIso.data as ActividadAgendaISORow[]).map(actividadAgendaISOFromRow)) }
    if (tareasSgo.data) { await db.tareasSGO.clear(); await db.tareasSGO.bulkPut((tareasSgo.data as TareaSGORow[]).map(tareaSGOFromRow)) }
    if (comentariosTareasSgo.data) { await db.comentariosTareasSGO.clear(); await db.comentariosTareasSGO.bulkPut((comentariosTareasSgo.data as ComentarioTareaSGORow[]).map(comentarioTareaSGOFromRow)) }

    // Tareas logisticas
    if (tlog.data) await db.tareasLogistica.bulkPut((tlog.data as TareaLogisticaRow[]).map(tareaLogFromRow))

    // Solicitudes logisticas (cola de material)
    if (slog.data) await db.solicitudesLogistica.bulkPut((slog.data as SolicitudLogisticaRow[]).map(solicitudLogFromRow))

    // Feriados (dias no laborables) -> Dexie + motor de calendario
    if (fers.data) await db.feriados.bulkPut((fers.data as FeriadoRow[]).map(feriadoFromRow))
    // v2.04: ausencias -> Dexie + registro personal del calendario.
    if (auss.data) await db.ausencias.bulkPut((auss.data as AusenciaRow[]).map(ausenciaFromRow))
    await recargarAusenciasCalendario()
    // v2.12: cortes de luz -> Dexie + registro de cálculo.
    if (cortes.data) await db.cortesLuz.bulkPut((cortes.data as CorteLuzRow[]).map(corteLuzFromRow))
    await recargarCortesLuz()
    await recargarFeriadosCalendario()

    // Mensajes + acuses de lectura
    if (msgs.data) await db.mensajes.bulkPut((msgs.data as MensajeRow[]).map(mensajeFromRow))
    if (lects.data) await db.mensajesLectura.bulkPut((lects.data as MensajeLecturaRow[]).map(lecturaFromRow))

    // Tareas (+ paradas anidadas). v2.65: solo si llegaron enteras.
    if (!tareasRows) {
      console.warn('[sync] no llegaron las tareas: se conservan las que tenía este equipo')
      registrarError('descarga', 'No llegaron las tareas al iniciar (se conservaron las del equipo)') // v2.67
    } else {
      await db.tareas.clear()
      const porTarea = new Map<string, ReturnType<typeof paradaFromRow>[]>()
      for (const pr of paradasRows) {
        const p = paradaFromRow(pr)
        const arr = porTarea.get(p.tareaId) ?? []
        arr.push(p)
        porTarea.set(p.tareaId, arr)
      }
      await db.tareas.bulkPut(
        tareasRows.map((r) => tareaFromRow(r, porTarea.get(r.id) ?? [])),
      )
      console.info(`[sync] ${tareasRows.length} tarea(s) y ${paradasRows.length} parada(s)` +
        (dias == null ? ' (histórico completo)' : ` (últimos ${dias} días + abiertas)`))
    }

    estado = { ...estado, ultimaSync: new Date().toISOString() }
    return 'ok'
  } catch (e) {
    console.warn('[sync] fetchInicial fallo:', e)
    registrarError('descarga', 'Falló la descarga inicial', e) // v2.67
    return 'error'
  } finally {
    estado = { ...estado, sincronizando: false }; emit()
  }
}

// ============================================================
// LECTURA: Realtime (nube -> Dexie). Respeta RLS por la sesion del usuario.
// ============================================================
let canal: RealtimeChannel | null = null
// v2.45 — EPP va en un canal APARTE: si a una base le falta alguna tabla epp_*
// (SQL sin correr), el error de suscripción queda acá y no corta el tiempo
// real de producción, logística y SGO.
let canalEpp: RealtimeChannel | null = null
// v2.80 — controles de calidad, también aparte (mismo motivo que EPP).
let canalCalidad: RealtimeChannel | null = null

type Payload = RealtimePostgresChangesPayload<Record<string, unknown>>

/** ¿Hay operaciones NUESTRAS todavía sin subir para esta tarea? Si las hay, el
 *  espejo local va ADELANTE de la nube y no hay que repescar nada: pisaríamos
 *  trabajo del operario que aún no viajó. (entidadId no está indexado, pero la
 *  cola se purga a las 24h y es chica.) */
async function tienePendientesDe(tareaId: string): Promise<boolean> {
  const ops = await db.syncQueue.filter((o) => !o.sincronizado && o.entidadId === tareaId).count()
  return ops > 0
}

/** Paradas frescas de UNA tarea, directo de Supabase. Devuelve null si no se
 *  pudo (sin red / error): en ese caso conservamos lo local y no rompemos nada. */
async function repescarParadas(tareaId: string): Promise<Parada[] | null> {
  if (!supabase || !navigator.onLine) return null
  const { data, error } = await supabase.from('paradas').select('*').eq('tarea_id', tareaId)
  if (error || !data) return null
  return (data as unknown as ParadaRow[]).map(paradaFromRow)
}

async function onTareaChange(payload: Payload) {
  if (payload.eventType === 'DELETE') {
    await db.tareas.delete((payload.old as { id: string }).id)
    return
  }
  const row = payload.new as unknown as TareaRow
  const existente = await db.tareas.get(row.id)
  let paradas = existente?.paradas ?? []

  // v1.77 — RECONCILIACION. Esta función mezcla dos fuentes: el ESTADO viene de
  // la nube (row) y las PARADAS del espejo local. Mientras lleguen todos los
  // eventos realtime de `paradas` coinciden, pero si se pierde uno (pestaña en
  // segundo plano, corte de Wi-Fi, o la tabla `paradas` sin publicar en
  // realtime) las dos fuentes quedan contradiciéndose PARA SIEMPRE: la tarea
  // figura 'pausada' y localmente no hay ninguna parada abierta que cerrar.
  // Eso dejaba el botón "Reanudar" muerto en la tablet del operario.
  //
  // Detectamos la contradicción y pedimos las paradas de ESA tarea (una query
  // por id, no un re-sync). Si no hay red, se conserva lo local: offline sigue
  // funcionando igual que antes.
  const hayAbiertaLocal = paradas.some((p) => !p.fin)
  const deberiaHaberAbierta = row.estado === 'pausada'
  if (hayAbiertaLocal !== deberiaHaberAbierta && !(await tienePendientesDe(row.id))) {
    const frescas = await repescarParadas(row.id)
    if (frescas) paradas = frescas
  }

  await db.tareas.put(tareaFromRow(row, paradas))
}

async function onParadaChange(payload: Payload) {
  if (payload.eventType === 'DELETE') {
    const old = payload.old as unknown as ParadaRow
    const t = await db.tareas.get(old.tarea_id)
    if (t) await db.tareas.put({ ...t, paradas: t.paradas.filter((p) => p.id !== old.id) })
    return
  }
  const p = paradaFromRow(payload.new as unknown as ParadaRow)
  const t = await db.tareas.get(p.tareaId)
  if (t) {
    const paradas = [...t.paradas.filter((x) => x.id !== p.id), p]
    await db.tareas.put({ ...t, paradas })
  }
}

async function onOrdenChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.ordenes.delete((payload.old as { id: string }).id); return }
  await db.ordenes.put(ordenFromRow(payload.new as unknown as OrdenRow))
}

async function onSemiChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.semielaborados.delete((payload.old as { id: string }).id); return }
  await db.semielaborados.put(semiFromRow(payload.new as unknown as SemiRow))
}

async function onMaquinaChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.maquinas.delete((payload.old as { id: string }).id); return }
  await db.maquinas.put(maquinaFromRow(payload.new as unknown as MaquinaRow))
}

async function onObjetivoChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.objetivos.delete((payload.old as { id: string }).id); return }
  await db.objetivos.put(objetivoFromRow(payload.new as unknown as ObjetivoRow))
}

async function onTareaLogChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.tareasLogistica.delete((payload.old as { id: string }).id); return }
  await db.tareasLogistica.put(tareaLogFromRow(payload.new as unknown as TareaLogisticaRow))
}

// v2.58: preparación/entrega de materiales (tablero de logística + aviso al operario).
async function onPreparacionChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.preparacionesMaterial.delete((payload.old as { id: string }).id); return }
  await db.preparacionesMaterial.put(preparacionFromRow(payload.new as unknown as PreparacionMaterialRow))
}

async function onOfComponentesChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.ofComponentes.delete((payload.old as { id: string }).id); return }
  await db.ofComponentes.put(ofComponentesFromRow(payload.new as unknown as OfComponentesRow))
}
async function onLotesConsumoChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.lotesConsumo.delete((payload.old as { id: string }).id); return }
  await db.lotesConsumo.put(lotesConsumoFromRow(payload.new as unknown as LotesConsumoRow))
}

async function onSolicitudLogChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.solicitudesLogistica.delete((payload.old as { id: string }).id); return }
  await db.solicitudesLogistica.put(solicitudLogFromRow(payload.new as unknown as SolicitudLogisticaRow))
}

// v2.04: una ausencia cargada desde otra máquina tiene que refrescar el
// calendario acá también, o los KPIs de esta pantalla siguen contando ese día.
// v2.12: un corte cargado desde otra máquina tiene que recalcular acá también.
async function onCorteLuzChange(payload: Payload) {
  if (payload.eventType === 'DELETE') await db.cortesLuz.delete((payload.old as { id: string }).id)
  else await db.cortesLuz.put(corteLuzFromRow(payload.new as unknown as CorteLuzRow))
  await recargarCortesLuz()
}

async function onAusenciaChange(payload: Payload) {
  if (payload.eventType === 'DELETE') await db.ausencias.delete((payload.old as { id: string }).id)
  else await db.ausencias.put(ausenciaFromRow(payload.new as unknown as AusenciaRow))
  await recargarAusenciasCalendario()
}

async function onFeriadoChange(payload: Payload) {
  if (payload.eventType === 'DELETE') await db.feriados.delete((payload.old as { id: string }).id)
  else await db.feriados.put(feriadoFromRow(payload.new as unknown as FeriadoRow))
  await recargarFeriadosCalendario() // refresca el calendario en vivo
}

async function onMensajeChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.mensajes.delete((payload.old as { id: string }).id); return }
  await db.mensajes.put(mensajeFromRow(payload.new as unknown as MensajeRow))
}
async function onLecturaChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.mensajesLectura.delete((payload.old as { id: string }).id); return }
  await db.mensajesLectura.put(lecturaFromRow(payload.new as unknown as MensajeLecturaRow))
}
async function onEstandarChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.estandares.delete((payload.old as { id: string }).id); return }
  await db.estandares.put(estandarFromRow(payload.new as unknown as TiempoEstandarRow))
}
async function onDespachoChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.despachos.delete((payload.old as { id: string }).id); return }
  await db.despachos.put(despachoFromRow(payload.new as unknown as DespachoRow))
}
async function onFleteChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.fletes.delete((payload.old as { id: string }).id); return }
  await db.fletes.put(fleteFromRow(payload.new as unknown as FleteRow))
}
async function onLaboratorioChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.laboratorio.delete((payload.old as { id: string }).id); return }
  await db.laboratorio.put(laboratorioFromRow(payload.new as unknown as LaboratorioRow))
}
async function onPlantillaChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.plantillasRecurrentes.delete((payload.old as { id: string }).id); return }
  await db.plantillasRecurrentes.put(plantillaFromRow(payload.new as unknown as PlantillaRecurrenteRow))
}
async function onEventoSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.eventosSGO.delete((payload.old as { id: string }).id); return }
  await db.eventosSGO.put(eventoSGOFromRow(payload.new as unknown as EventoSGORow))
}
async function onAccionSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.accionesSGO.delete((payload.old as { id: string }).id); return }
  await db.accionesSGO.put(accionSGOFromRow(payload.new as unknown as AccionSGORow))
}
async function onIndicadorSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.indicadoresSGO.delete((payload.old as { id: string }).id); return }
  await db.indicadoresSGO.put(indicadorSGOFromRow(payload.new as unknown as IndicadorSGORow))
}
async function onMedicionIndicadorSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.medicionesIndicadoresSGO.delete((payload.old as { id: string }).id); return }
  await db.medicionesIndicadoresSGO.put(medicionIndicadorSGOFromRow(payload.new as unknown as MedicionIndicadorSGORow))
}
async function onAuditoriaSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.auditoriaSGO.delete((payload.old as { id: string }).id); return }
  await db.auditoriaSGO.put(auditoriaSGOFromRow(payload.new as unknown as AuditoriaSGORow))
}
async function onControlProgramadoSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.controlesProgramadosSGO.delete((payload.old as { id: string }).id); return }
  await db.controlesProgramadosSGO.put(controlProgramadoSGOFromRow(payload.new as unknown as ControlProgramadoSGORow))
}
async function onEjecucionControlSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.ejecucionesControlesSGO.delete((payload.old as { id: string }).id); return }
  await db.ejecucionesControlesSGO.put(ejecucionControlSGOFromRow(payload.new as unknown as EjecucionControlSGORow))
}
async function onActividadAgendaISOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.agendaISO.delete((payload.old as { id: string }).id); return }
  await db.agendaISO.put(actividadAgendaISOFromRow(payload.new as unknown as ActividadAgendaISORow))
}
async function onTareaSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.tareasSGO.delete((payload.old as { id: string }).id); return }
  await db.tareasSGO.put(tareaSGOFromRow(payload.new as unknown as TareaSGORow))
}
async function onComentarioTareaSGOChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.comentariosTareasSGO.delete((payload.old as { id: string }).id); return }
  await db.comentariosTareasSGO.put(comentarioTareaSGOFromRow(payload.new as unknown as ComentarioTareaSGORow))
}

async function onColaboradorEppChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.colaboradoresEpp.delete((payload.old as { id: string }).id); return }
  await db.colaboradoresEpp.put(colaboradorEppFromRow(payload.new as unknown as ColaboradorEppRow))
}
async function onEntregaEppChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.entregasEpp.delete((payload.old as { id: string }).id); return }
  await db.entregasEpp.put(entregaEppFromRow(payload.new as unknown as EntregaEppRow))
}
async function onSolicitudEppChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.solicitudesEpp.delete((payload.old as { id: string }).id); return }
  await db.solicitudesEpp.put(solicitudEppFromRow(payload.new as unknown as SolicitudEppRow))
}
async function onReglaEppChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.reglasEpp.delete((payload.old as { id: string }).id); return }
  await db.reglasEpp.put(reglaEppFromRow(payload.new as unknown as ReglaEppRow))
}

async function onControlCalidadChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.controlesCalidad.delete((payload.old as { id: string }).id); return }
  await db.controlesCalidad.put(controlCalidadFromRow(payload.new as unknown as ControlCalidadRow))
}
function suscribirRealtimeCalidad() {
  if (!supabase || canalCalidad) return
  canalCalidad = supabase
    .channel('inelpa-calidad')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'controles_calidad' }, onControlCalidadChange)
    .subscribe((estado) => {
      if (estado === 'CHANNEL_ERROR') console.warn('[sync] tiempo real de controles de calidad no disponible (¿falta el SQL v2.80?)')
    })
}

async function onPersonalLogisticaChange(payload: Payload) {
  if (payload.eventType === 'DELETE') { await db.personalLogistica.delete((payload.old as { id: string }).id); return }
  await db.personalLogistica.put(personalFromRow(payload.new as unknown as PersonalLogisticaRow))
}

// v2.45 — hasta ahora las tablas de EPP no tenían tiempo real: una autorización
// de HyS o una anulación no llegaba a la tablet del pañol hasta volver a entrar.
function suscribirRealtimeEpp() {
  if (!supabase || canalEpp) return
  canalEpp = supabase
    .channel('inelpa-epp')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'epp_colaboradores' }, onColaboradorEppChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'epp_entregas' }, onEntregaEppChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'epp_solicitudes' }, onSolicitudEppChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'epp_reglas' }, onReglaEppChange)
    // v2.71: el equipo de logística viaja por este canal aparte por la misma
    // razón que EPP: si la tabla no existe todavía, no corta el canal principal.
    .on('postgres_changes', { event: '*', schema: 'public', table: 'logistica_personal' }, onPersonalLogisticaChange)
    .subscribe((estado) => {
      if (estado === 'CHANNEL_ERROR') console.warn('[sync] tiempo real de EPP no disponible (¿falta correr el SQL de EPP?)')
    })
}

// v2.63: último estado del canal de tiempo real (lo muestra el diagnóstico de Mi trabajo).
let estadoTiempoReal: { estado: string; en?: string } = { estado: 'sin iniciar' }
export function estadoTiempoRealSync(): { estado: string; en?: string } { return { ...estadoTiempoReal } }

function suscribirRealtime() {
  suscribirRealtimeEpp()
  suscribirRealtimeCalidad()
  if (!supabase || canal) return
  canal = supabase
    .channel('inelpa-sync')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tareas' }, onTareaChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'paradas' }, onParadaChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'ordenes' }, onOrdenChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'semielaborados' }, onSemiChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'maquinas' }, onMaquinaChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'objetivos' }, onObjetivoChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tareas_logistica' }, onTareaLogChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'solicitudes_logistica' }, onSolicitudLogChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'preparaciones_material' }, onPreparacionChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sap_of_componentes' }, onOfComponentesChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'lotes_consumo' }, onLotesConsumoChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'feriados' }, onFeriadoChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'ausencias' }, onAusenciaChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'cortes_luz' }, onCorteLuzChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'mensajes' }, onMensajeChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'mensajes_lectura' }, onLecturaChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tiempos_estandar' }, onEstandarChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'despachos' }, onDespachoChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'fletes_internos' }, onFleteChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'laboratorio' }, onLaboratorioChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'plantillas_recurrentes' }, onPlantillaChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_eventos' }, onEventoSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_acciones' }, onAccionSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_indicadores' }, onIndicadorSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_indicador_mediciones' }, onMedicionIndicadorSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_auditoria' }, onAuditoriaSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_controles_programados' }, onControlProgramadoSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_control_ejecuciones' }, onEjecucionControlSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_agenda_iso' }, onActividadAgendaISOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_tareas' }, onTareaSGOChange)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'sgo_tarea_comentarios' }, onComentarioTareaSGOChange)
    // v2.59: cada vez que el tiempo real (re)conecta, se recupera lo que pasó
    // mientras estuvo caído. Supabase NO reenvía los avisos perdidos: sin esto,
    // una tarea asignada durante un corte de Wi-Fi no llegaba nunca a la tablet.
    .subscribe((estadoCanal) => {
      estadoTiempoReal = { estado: estadoCanal, en: new Date().toISOString() } // v2.63: panel de diagnóstico
      if (estadoCanal === 'SUBSCRIBED') void ponerseAlDiaTareas('tiempo real')
      else if (estadoCanal === 'CHANNEL_ERROR' || estadoCanal === 'TIMED_OUT') {
        console.warn(`[sync] tiempo real: ${estadoCanal}; se reintenta solo`)
        registrarError('tiempo_real', `Canal de tiempo real: ${estadoCanal}`) // v2.67
      }
    })
}

// Arranca la sincronizacion al haber sesion (lo llama AuthContext).
// Idempotente: ignora llamadas repetidas (ej. refresh de token) si ya esta activa.
let syncActiva = false
export async function iniciarSync(rol?: Rol): Promise<void> {
  if (!BACKEND_ACTIVO || syncActiva) return
  syncActiva = true
  // v2.65: sin sesión no se arranca nada y queda libre para reintentar cuando
  // el usuario vuelva a entrar (si quedaba "activa", el nuevo login no bajaba datos).
  if (await fetchInicial(rol) === 'sin_sesion') { syncActiva = false; return }
  activarPonerseAlDia() // v2.59: red de seguridad del tiempo real (ver ponerseAlDia.ts)
  suscribirRealtime()
  void procesarCola() // vaciar cualquier cambio offline pendiente
}

// Corta la sincronizacion al cerrar sesion.
export async function detenerSync(): Promise<void> {
  desactivarPonerseAlDia()
  if (canal && supabase) { await supabase.removeChannel(canal) }
  canal = null
  if (canalEpp && supabase) { await supabase.removeChannel(canalEpp) }
  canalEpp = null
  if (canalCalidad && supabase) { await supabase.removeChannel(canalCalidad) }
  canalCalidad = null
  syncActiva = false
}

// ============================================================
// ESCRITURA: outbox offline-first (Dexie -> Supabase)
// ============================================================
// ============================================================
// v2.41 — USUARIO DE SOLO LECTURA (rol Diseño): red de seguridad.
// Las pantallas ya esconden los botones de edición, pero si algún camino se
// escapa, acá se corta: nada de producción llega a la cola de subida. Sin
// esto la operación quedaría trabada con error de permisos (la base tampoco
// lo deja escribir) y el aviso rojo de sync le aparecería a Diseño.
// Única excepción: marcar un mensaje como leído (es suyo, no es producción).
// App.tsx lo enciende según el rol al iniciar sesión.
// ============================================================
let modoSoloLectura = false
export function setModoSoloLectura(v: boolean): void { modoSoloLectura = v }
const PERMITIDAS_SOLO_LECTURA: ReadonlySet<SyncOp['entidad']> = new Set<SyncOp['entidad']>(['mensaje_lectura'])

export async function encolar(op: Omit<SyncOp, 'id' | 'ts' | 'sincronizado'>) {
  if (modoSoloLectura && !PERMITIDAS_SOLO_LECTURA.has(op.entidad)) {
    throw new Error('Tu usuario es de solo lectura: podés consultar, pero no modificar datos.')
  }
  const full: SyncOp = { ...op, id: crypto.randomUUID(), ts: new Date().toISOString(), sincronizado: false }
  await db.syncQueue.add(full)
  await refreshPendientes()
  void procesarCola()
}

// v1.71: los reintentos SOLO cuentan cuando se llegó al servidor. Un corte de
// Wi-Fi puede durar horas y no debe costar ni una operación.
const MAX_INTENTOS = 25
// Cada cuánto se limpian las operaciones ya subidas (la cola crecía sin fin).
const RETENCION_OK_MS = 24 * 3600 * 1000

let procesando = false

/** Ordena la cola CRONOLÓGICAMENTE. Es imprescindible: el id es un UUID
 *  aleatorio, así que sin esto las operaciones se subían en orden arbitrario y
 *  una parada podía llegar antes que su tarea (violación de clave foránea). */
function porFecha(a: SyncOp, b: SyncOp): number {
  return a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0
}

export async function procesarCola(): Promise<void> {
  if (procesando) return
  procesando = true
  try {
    if (!navigator.onLine) return          // sin red: se reintenta solo más tarde

    // v1.18: renovar/validar la sesion ANTES de vaciar la cola. Si esta vencida y
    // no se puede renovar, se pausa (no se loopea) y se pide re-login via estado.
    if (!(await asegurarSesion())) {
      estado = { ...estado, sesionInvalida: true }; emit()
      return
    }
    if (estado.sesionInvalida) { estado = { ...estado, sesionInvalida: false }; emit() }

    // Solo ops sin sincronizar y sin error definitivo, EN ORDEN DE CREACIÓN.
    const pend = (await db.syncQueue.filter((op) => !op.sincronizado && !op.errorSync).toArray())
      .sort(porFecha)

    for (const op of pend) {
      const r = await empujar(op)
      if (r.estado === 'ok') {
        await db.syncQueue.update(op.id, { sincronizado: true })
        continue
      }

      if (r.estado === 'red') {
        // No se llegó al servidor. NO se incrementa el contador: cortamos y
        // reintentamos entero en el próximo ciclo, cuando vuelva la señal.
        console.warn(`[sync] sin conexión al subir ${op.entidad}/${op.entidadId}. Queda en cola.`)
        break
      }

      const intentos = (op.intentos ?? 0) + 1
      if (r.estado === 'fatal') {
        console.error(`[sync] ⛔ DESCARTADA ${op.entidad}/${op.entidadId} (${op.tipo}) — error definitivo: ${r.msg}`, op.payload)
        registrarError('sync', `No se pudo subir ${op.entidad} (error definitivo)`, `${op.entidadId} · ${r.msg ?? ''}`) // v2.67
        await db.syncQueue.update(op.id, { errorSync: r.msg ?? 'error definitivo', intentos })
        continue
      }
      // Transitorio (sesión, 5xx, clave foránea): se reintenta muchas veces antes
      // de rendirse. La clave foránea se resuelve sola cuando sube la fila padre.
      if (intentos >= MAX_INTENTOS) {
        console.error(`[sync] ⛔ DESCARTADA ${op.entidad}/${op.entidadId} — ${intentos} intentos: ${r.msg}`, op.payload)
        registrarError('sync', `No se pudo subir ${op.entidad} (reintentos agotados)`, `${op.entidadId} · ${r.msg ?? ''}`) // v2.67
        await db.syncQueue.update(op.id, { errorSync: `reintentos agotados: ${r.msg ?? ''}`, intentos })
        continue
      }
      await db.syncQueue.update(op.id, { intentos })
      // Se sigue con las demás: una op trabada no debe frenar a las que sí pueden subir.
    }

    // v1.66: misma pasada para la cola offline de avisos de mantenimiento
    // (online garantizado aqui; la funcion tiene su propio guard y nunca lanza).
    await procesarColaAvisosMant()
    await limpiarColaVieja()
    estado = { ...estado, ultimaSync: new Date().toISOString() }
  } finally {
    procesando = false
    await refreshPendientes()
  }
}

/** Borra las operaciones ya subidas hace más de un día. Antes la cola crecía
 *  para siempre y cada ciclo tenía que recorrerla entera. */
async function limpiarColaVieja(): Promise<void> {
  const limite = new Date(Date.now() - RETENCION_OK_MS).toISOString()
  const viejas = await db.syncQueue.filter((op) => !!op.sincronizado && op.ts < limite).toArray()
  if (viejas.length) await db.syncQueue.bulkDelete(viejas.map((o) => o.id))
}

type EmpujeResultado = { estado: 'ok' | 'red' | 'retry' | 'fatal'; msg?: string }
const OK_EMPUJE: EmpujeResultado = { estado: 'ok' }
// Traduce un error de Supabase a resultado clasificado (retry vs fatal).
function fallo(contexto: string, msg: string): EmpujeResultado {
  return { estado: clasificarErrorSync(msg), msg: `${contexto}: ${msg}` }
}

// Empuja una operacion al backend (con mapeo camelCase -> snake_case).
// v1.18: devuelve 'ok' | 'retry' (transitorio) | 'fatal' (definitivo). NUNCA
// bloquea la cola: quien llama decide descartar la op fatal y seguir.
// En modo demo (sin .env) confirma localmente.
async function empujar(op: SyncOp): Promise<EmpujeResultado> {
  if (!BACKEND_ACTIVO || !supabase) return OK_EMPUJE // modo demo: nada que enviar
  try {
    // Borrado fisico (solo gestion, via RLS). La tabla de cada entidad.
    if (op.tipo === 'delete') {
      if (op.entidad === 'indicador_sgo') {
        const { data, error } = await supabase.from('sgo_indicadores').delete().eq('id', op.entidadId).select('id')
        if (error) return fallo('delete indicador_sgo', error.message)
        if (!data?.length) return fallo('delete indicador_sgo', 'Supabase no eliminó el KPI. Verificar permiso exclusivo de Lorenzo y migración SGO v1.69.')
        return OK_EMPUJE
      }
      if (op.entidad === 'evento_sgo') {
        const { data, error } = await supabase.from('sgo_eventos').delete().eq('id', op.entidadId).select('id')
        if (error) return fallo('delete evento_sgo', error.message)
        if (!data?.length) return fallo('delete evento_sgo', 'Supabase no eliminó el evento. Verificar permiso exclusivo de Lorenzo y migración SGO v1.69.')
        return OK_EMPUJE
      }
      if (op.entidad === 'control_programado_sgo') {
        const { data, error } = await supabase.from('sgo_controles_programados').delete().eq('id', op.entidadId).select('id')
        if (error) return fallo('delete control_programado_sgo', error.message)
        if (!data?.length) return fallo('delete control_programado_sgo', 'Supabase no eliminó el control. Verificar que el usuario sea Lorenzo y que el control no tenga ejecuciones históricas.')
        return OK_EMPUJE
      }
      const tabla = op.entidad === 'tarea' ? 'tareas'
        : op.entidad === 'orden' ? 'ordenes'
        : op.entidad === 'semielaborado' ? 'semielaborados'
        : op.entidad === 'objetivo' ? 'objetivos'
        : op.entidad === 'tarea_logistica' ? 'tareas_logistica'
        : op.entidad === 'solicitud_logistica' ? 'solicitudes_logistica'
        : op.entidad === 'preparacion_material' ? 'preparaciones_material'
        : op.entidad === 'feriado' ? 'feriados'
        : op.entidad === 'ausencia' ? 'ausencias'
        : op.entidad === 'corte_luz' ? 'cortes_luz'
        : op.entidad === 'mensaje' ? 'mensajes'
        : op.entidad === 'mensaje_lectura' ? 'mensajes_lectura'
        : op.entidad === 'estandar' ? 'tiempos_estandar'
        : op.entidad === 'despacho' ? 'despachos'
        : op.entidad === 'flete' ? 'fletes_internos'
        : op.entidad === 'laboratorio' ? 'laboratorio'
        : op.entidad === 'plantilla_recurrente' ? 'plantillas_recurrentes'
        : op.entidad === 'accion_sgo' ? 'sgo_acciones'
        : op.entidad === 'medicion_indicador_sgo' ? 'sgo_indicador_mediciones'
        : op.entidad === 'ejecucion_control_sgo' ? 'sgo_control_ejecuciones'
        : op.entidad === 'agenda_iso' ? 'sgo_agenda_iso'
        : op.entidad === 'tarea_sgo' ? 'sgo_tareas'
        : op.entidad === 'comentario_tarea_sgo' ? 'sgo_tarea_comentarios'
        : op.entidad === 'colaborador_epp' ? 'epp_colaboradores'
        : op.entidad === 'entrega_epp' ? 'epp_entregas'
        : op.entidad === 'solicitud_epp' ? 'epp_solicitudes'
        : op.entidad === 'regla_epp' ? 'epp_reglas'
        : op.entidad === 'personal_logistica' ? 'logistica_personal'
        : op.entidad === 'control_calidad' ? 'controles_calidad'
        : op.entidad === 'lotes_consumo' ? 'lotes_consumo'
        : 'paradas'
      const { error } = await supabase.from(tabla).delete().eq('id', op.entidadId)
      if (error) return fallo(`delete ${op.entidad}`, error.message)
      return OK_EMPUJE
    }
    switch (op.entidad) {
      case 'tarea': {
        const t = op.payload as Tarea
        const row = tareaToRow(t)
        // Por RLS, el operario solo puede UPDATE (no INSERT). Intentamos update
        // primero; si no existia la fila (gestion creando), recien ahi insert.
        const upd = await supabase.from('tareas').update(row).eq('id', t.id).select('id')
        if (upd.error) return fallo('update tarea', upd.error.message)
        if (!upd.data || upd.data.length === 0) {
          const ins = await supabase.from('tareas').insert(row)
          if (ins.error) return fallo('insert tarea', ins.error.message)
        }
        // Las paradas de la tarea van a su propia tabla.
        if (t.paradas?.length) {
          const { error: ep } = await supabase
            .from('paradas')
            .upsert(t.paradas.map(paradaToRow), { onConflict: 'id' })
          if (ep) return fallo('upsert paradas', ep.message)
        }
        return OK_EMPUJE
      }
      case 'orden': {
        const { error } = await supabase.from('ordenes').upsert(ordenToRow(op.payload as OrdenProduccion), { onConflict: 'id' })
        return error ? fallo('upsert orden', error.message) : OK_EMPUJE
      }
      case 'semielaborado': {
        const { error } = await supabase.from('semielaborados').upsert(semiToRow(op.payload as Semielaborado), { onConflict: 'id' })
        return error ? fallo('upsert semielaborado', error.message) : OK_EMPUJE
      }
      case 'parada': {
        const { error } = await supabase.from('paradas').upsert(paradaToRow(op.payload as Parameters<typeof paradaToRow>[0]), { onConflict: 'id' })
        return error ? fallo('upsert parada', error.message) : OK_EMPUJE
      }
      case 'objetivo': {
        const { error } = await supabase.from('objetivos').upsert(objetivoToRow(op.payload as Objetivo), { onConflict: 'id' })
        return error ? fallo('upsert objetivo', error.message) : OK_EMPUJE
      }
      case 'estandar': {
        const { error } = await supabase.from('tiempos_estandar').upsert(estandarToRow(op.payload as TiempoEstandar), { onConflict: 'id' })
        return error ? fallo('upsert estandar', error.message) : OK_EMPUJE
      }
      case 'despacho': {
        const { error } = await supabase.from('despachos').upsert(despachoToRow(op.payload as DespachoTrafo), { onConflict: 'id' })
        return error ? fallo('upsert despacho', error.message) : OK_EMPUJE
      }
      case 'flete': {
        const { error } = await supabase.from('fletes_internos').upsert(fleteToRow(op.payload as FleteInterno), { onConflict: 'id' })
        return error ? fallo('upsert flete', error.message) : OK_EMPUJE
      }
      case 'laboratorio': {
        const { error } = await supabase.from('laboratorio').upsert(laboratorioToRow(op.payload as TareaLaboratorio), { onConflict: 'id' })
        return error ? fallo('upsert laboratorio', error.message) : OK_EMPUJE
      }
      // v1.83 — EPP. Los tres son upsert simple por id (sin reglas especiales).
      case 'colaborador_epp': {
        const { error } = await supabase.from('epp_colaboradores').upsert(colaboradorEppToRow(op.payload as ColaboradorEpp), { onConflict: 'id' })
        if (error) return fallo('upsert colaborador_epp', error.message)
        return OK_EMPUJE
      }
      case 'entrega_epp': {
        const { error } = await supabase.from('epp_entregas').upsert(entregaEppToRow(op.payload as EntregaEpp), { onConflict: 'id' })
        if (error) return fallo('upsert entrega_epp', error.message)
        return OK_EMPUJE
      }
      case 'personal_logistica': {
        const { error } = await supabase.from('logistica_personal').upsert(personalToRow(op.payload as PersonalLogistica), { onConflict: 'id' })
        if (error) return fallo('upsert personal_logistica', error.message)
        return OK_EMPUJE
      }
      case 'control_calidad': {
        const { error } = await supabase.from('controles_calidad').upsert(controlCalidadToRow(op.payload as ControlCalidad), { onConflict: 'id' })
        if (error) return fallo('upsert control_calidad', error.message)
        return OK_EMPUJE
      }
      case 'regla_epp': {
        const { error } = await supabase.from('epp_reglas').upsert(reglaEppToRow(op.payload as ReglaEpp), { onConflict: 'id' })
        if (error) return fallo('upsert regla_epp', error.message)
        return OK_EMPUJE
      }
      case 'solicitud_epp': {
        const { error } = await supabase.from('epp_solicitudes').upsert(solicitudEppToRow(op.payload as SolicitudEpp), { onConflict: 'id' })
        if (error) return fallo('upsert solicitud_epp', error.message)
        return OK_EMPUJE
      }
      case 'plantilla_recurrente': {
        const { error } = await supabase.from('plantillas_recurrentes').upsert(plantillaToRow(op.payload as PlantillaRecurrente), { onConflict: 'id' })
        return error ? fallo('upsert plantilla', error.message) : OK_EMPUJE
      }
      case 'evento_sgo': {
        const row = eventoSGOToRow(op.payload as EventoSGO)
        // Un cierre siempre modifica un expediente existente. Usar upsert hacía
        // que PostgREST evaluara también la política INSERT y algunos cierres
        // válidos quedaran rechazados por RLS. Primero intentamos UPDATE; solo si
        // la fila todavía no existe (detección nueva) hacemos INSERT.
        const upd = await supabase.from('sgo_eventos').update(row).eq('id', row.id).select('id')
        if (upd.error) return fallo('update evento_sgo', upd.error.message)
        if (!upd.data?.length) {
          const ins = await supabase.from('sgo_eventos').insert(row)
          // v2.91: si una tablet con la versión vieja ya abrió ese caso sola, la
          // base no admite otro con la misma parada. Lo que cargó el encargado
          // (causa, solución, tiempo) no se puede perder: entra con clave propia.
          if (ins.error && row.retrabajo?.circuito === 'encargado' && /idx_sgo_nc_(parada|defecto_final)_unica/.test(ins.error.message)) {
            const otra = await supabase.from('sgo_eventos').insert({ ...row, parada_id: `rt_${row.id}`, retrabajo: { ...row.retrabajo, origen: 'parada_calidad' } })
            return otra.error ? fallo('insert evento_sgo', otra.error.message) : OK_EMPUJE
          }
          if (ins.error) return fallo('insert evento_sgo', ins.error.message)
        }
        return OK_EMPUJE
      }
      case 'accion_sgo': {
        const row = accionSGOToRow(op.payload as AccionSGO)
        const upd = await supabase.from('sgo_acciones').update(row).eq('id', row.id).select('id')
        if (upd.error) return fallo('update accion_sgo', upd.error.message)
        if (!upd.data?.length) {
          const ins = await supabase.from('sgo_acciones').insert(row)
          if (ins.error) return fallo('insert accion_sgo', ins.error.message)
        }
        return OK_EMPUJE
      }
      case 'indicador_sgo': {
        const { error } = await supabase.from('sgo_indicadores').upsert(indicadorSGOToRow(op.payload as IndicadorSGO), { onConflict: 'id' })
        return error ? fallo('upsert indicador_sgo', error.message) : OK_EMPUJE
      }
      case 'medicion_indicador_sgo': {
        const { error } = await supabase.from('sgo_indicador_mediciones').upsert(medicionIndicadorSGOToRow(op.payload as MedicionIndicadorSGO), { onConflict: 'id' })
        return error ? fallo('upsert medicion_indicador_sgo', error.message) : OK_EMPUJE
      }
      case 'control_programado_sgo': {
        const { error } = await supabase.from('sgo_controles_programados').upsert(controlProgramadoSGOToRow(op.payload as ControlProgramadoSGO), { onConflict: 'id' })
        return error ? fallo('upsert control_programado_sgo', error.message) : OK_EMPUJE
      }
      case 'ejecucion_control_sgo': {
        const { error } = await supabase.from('sgo_control_ejecuciones').upsert(ejecucionControlSGOToRow(op.payload as EjecucionControlSGO), { onConflict: 'id', ignoreDuplicates: true })
        return error ? fallo('upsert ejecucion_control_sgo', error.message) : OK_EMPUJE
      }
      case 'agenda_iso': {
        const { error } = await supabase.from('sgo_agenda_iso').upsert(actividadAgendaISOToRow(op.payload as ActividadAgendaISO), { onConflict: 'id' })
        return error ? fallo('upsert agenda_iso', error.message) : OK_EMPUJE
      }
      case 'tarea_sgo': {
        const { error } = await supabase.from('sgo_tareas').upsert(tareaSGOToRow(op.payload as TareaSGO), { onConflict: 'id' })
        return error ? fallo('upsert tarea_sgo', error.message) : OK_EMPUJE
      }
      case 'comentario_tarea_sgo': {
        const { error } = await supabase.from('sgo_tarea_comentarios').upsert(comentarioTareaSGOToRow(op.payload as ComentarioTareaSGO), { onConflict: 'id' })
        return error ? fallo('upsert comentario_tarea_sgo', error.message) : OK_EMPUJE
      }
      case 'tarea_logistica': {
        const { error } = await supabase.from('tareas_logistica').upsert(tareaLogToRow(op.payload as TareaLogistica), { onConflict: 'id' })
        return error ? fallo('upsert tarea_logistica', error.message) : OK_EMPUJE
      }
      // v2.58: FALTABA. Sin este case la solicitud caía en `default`, se daba
      // por subida y se descartaba: el estado de la cola de material (en
      // camino / entregado) nunca llegaba a la base. En la copia de producción
      // (INELPA-TEST) hay 0 filas en solicitudes_logistica.
      case 'solicitud_logistica': {
        const { error } = await supabase.from('solicitudes_logistica').upsert(solicitudLogToRow(op.payload as SolicitudLogistica), { onConflict: 'id' })
        return error ? fallo('upsert solicitud_logistica', error.message) : OK_EMPUJE
      }
      case 'lotes_consumo': {
        const { error } = await supabase.from('lotes_consumo').upsert(lotesConsumoToRow(op.payload as LotesConsumo), { onConflict: 'id' })
        return error ? fallo('upsert lotes_consumo', error.message) : OK_EMPUJE
      }
      case 'preparacion_material': {
        const { error } = await supabase.from('preparaciones_material').upsert(preparacionToRow(op.payload as PreparacionMaterial), { onConflict: 'id' })
        return error ? fallo('upsert preparacion_material', error.message) : OK_EMPUJE
      }
      case 'feriado': {
        const { error } = await supabase.from('feriados').upsert(feriadoToRow(op.payload as Feriado), { onConflict: 'id' })
        return error ? fallo('upsert feriado', error.message) : OK_EMPUJE
      }
      case 'corte_luz': {
        const { error } = await supabase.from('cortes_luz').upsert(corteLuzToRow(op.payload as CorteLuz), { onConflict: 'id' })
        return error ? fallo('upsert corte_luz', error.message) : OK_EMPUJE
      }
      case 'ausencia': {
        const { error } = await supabase.from('ausencias').upsert(ausenciaToRow(op.payload as Ausencia), { onConflict: 'id' })
        return error ? fallo('upsert ausencia', error.message) : OK_EMPUJE
      }
      case 'mensaje': {
        const { error } = await supabase.from('mensajes').upsert(mensajeToRow(op.payload as Mensaje), { onConflict: 'id' })
        return error ? fallo('upsert mensaje', error.message) : OK_EMPUJE
      }
      case 'mensaje_lectura': {
        const { error } = await supabase.from('mensajes_lectura').upsert(lecturaToRow(op.payload as MensajeLectura), { onConflict: 'id' })
        return error ? fallo('upsert mensaje_lectura', error.message) : OK_EMPUJE
      }
      default:
        return OK_EMPUJE
    }
  } catch (e) {
    // Excepción (típicamente red). v1.71: si fue de red se marca como 'red' para
    // que NO consuma un intento — un corte largo no puede costar trabajo cargado.
    const msg = e instanceof Error ? e.message : String(e)
    return { estado: esErrorDeRed(e) ? 'red' : clasificarErrorSync(msg), msg: `excepcion: ${msg}` }
  }
}

// ============================================================
// v1.18: ESCAPE HATCH — purgar / reintentar la cola de sync (para PC trabada).
// ============================================================
// ============================================================
// v2.31 — PÉRDIDA DE DATOS EN LAS TABLETS (28/9/2026).
//
// Reporte: "Reintentar no hace nada, la única salida es Purgar, y purgar
// borra las tareas que los operarios terminaron". Tres causas:
//
// 1) Reintentar DISPARABA el reenvío sin esperarlo (`void procesarCola()`) y
//    devolvía al instante. El modal nunca sabía qué había pasado.
// 2) Si justo había un ciclo de sync corriendo (cada 20s, más focus/visibility),
//    `procesarCola` salía por `if (procesando) return` y el reintento se perdía
//    en silencio.
// 3) LA DE FONDO: una operación con error DEFINITIVO (permiso, dato inválido,
//    columna inexistente) se vuelve a rechazar igual cada vez. Reintentar la
//    saca del parking, falla en el acto y vuelve al parking. Y el MOTIVO solo
//    iba a la consola del navegador, que en una tablet no ve nadie.
//
// Ahora: reintentar ESPERA el ciclo en curso, corre uno propio, y devuelve qué
// pasó con cada operación; el modal lista los errores con su motivo; y purgar
// DESCARGA UN RESPALDO antes de borrar. El respaldo es la red de seguridad: el
// payload de cada operación es la fila completa, así que se puede reconstruir.
// ============================================================

/** Una operación que no pudo subir, con el motivo, para mostrarla en pantalla. */
export interface OpConError {
  id: string
  entidad: string
  entidadId: string
  tipo: string
  motivo: string
  intentos: number
  ts: string
}

export async function listarErroresSync(): Promise<OpConError[]> {
  const ops = await db.syncQueue.filter((op) => !!op.errorSync).toArray()
  return ops.sort(porFecha).map((op) => ({
    id: op.id, entidad: op.entidad, entidadId: op.entidadId, tipo: op.tipo,
    motivo: op.errorSync ?? '', intentos: op.intentos ?? 0, ts: op.ts,
  }))
}

/**
 * Descarga como JSON TODO lo que no subió (pendientes y con error).
 * Es lo único que evita perder trabajo si después se purga: cada operación
 * lleva la fila completa (la tarea con sus horarios, la parada, etc.).
 * @returns cuántas operaciones se exportaron (0 = no había nada).
 */
export async function exportarColaPendiente(): Promise<number> {
  const ops = (await db.syncQueue.filter((op) => !op.sincronizado).toArray()).sort(porFecha)
  if (ops.length === 0) return 0
  const contenido = JSON.stringify({ exportado: new Date().toISOString(), cantidad: ops.length, ops }, null, 2)
  const blob = new Blob([contenido], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `respaldo_sync_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return ops.length
}

// Borra TODA la cola local pendiente (descarta cambios no subidos). Uso de
// emergencia cuando la cola quedo trabada; devuelve cuantas ops se purgaron.
// v2.31: SIEMPRE descarga el respaldo antes. Si no se pudo generar, no purga.
export async function purgarColaSync(): Promise<{ purgadas: number; respaldadas: number }> {
  const ops = await db.syncQueue.filter((op) => !op.sincronizado).toArray()
  let respaldadas = 0
  if (ops.length > 0) {
    respaldadas = await exportarColaPendiente()
    if (respaldadas !== ops.length) throw new Error('No se pudo generar el respaldo. No se purgó nada.')
  }
  await db.syncQueue.clear()
  await refreshPendientes()
  return { purgadas: ops.length, respaldadas }
}

/** Espera a que termine el ciclo de sync en curso, con tope, para no pisarlo. */
async function esperarCicloLibre(maxMs = 20000): Promise<void> {
  const hasta = Date.now() + maxMs
  while (procesando && Date.now() < hasta) {
    await new Promise((r) => setTimeout(r, 250))
  }
}

export interface ResultadoReintento {
  reintentadas: number
  subieron: number
  /** Volvieron a fallar: error DEFINITIVO. Reintentar no las va a arreglar. */
  siguenConError: number
  /** Quedaron en cola esperando (sin red o error transitorio). No se pierden. */
  enEspera: number
  sinConexion: boolean
  sesionInvalida: boolean
}

// Reintenta las ops con error y ESPERA el resultado (v2.31).
export async function reintentarErroresSync(): Promise<ResultadoReintento> {
  const errs = await db.syncQueue.filter((op) => !!op.errorSync).toArray()
  const vacio: ResultadoReintento = {
    reintentadas: 0, subieron: 0, siguenConError: 0, enEspera: 0,
    sinConexion: !navigator.onLine, sesionInvalida: !!estado.sesionInvalida,
  }
  if (errs.length === 0) return vacio

  for (const op of errs) await db.syncQueue.update(op.id, { errorSync: undefined, intentos: 0 })
  await refreshPendientes()

  // Si hay un ciclo corriendo, se lo espera: antes `procesarCola` salía por el
  // guard `procesando` y el reintento se perdía sin avisar.
  await esperarCicloLibre()
  await procesarCola()

  const despues = await db.syncQueue.bulkGet(errs.map((o) => o.id))
  let subieron = 0, siguenConError = 0, enEspera = 0
  for (const op of despues) {
    if (!op || op.sincronizado) subieron++
    else if (op.errorSync) siguenConError++
    else enEspera++
  }
  return {
    reintentadas: errs.length, subieron, siguenConError, enEspera,
    sinConexion: !navigator.onLine, sesionInvalida: !!estado.sesionInvalida,
  }
}

// ============================================================
// Helpers de alto nivel: persistir entidad en Dexie + encolar sync.
// ============================================================
export async function guardarTarea(t: Tarea): Promise<void> {
  await db.tareas.put(t)
  await encolar({ entidad: 'tarea', entidadId: t.id, tipo: 'upsert', payload: t })
}

/** Actualiza solo una parada y su copia embebida local, sin reescribir la tarea completa en Supabase. */
export async function guardarDecisionParadaCalidad(p: Parada): Promise<void> {
  await db.transaction('rw', db.tareas, async () => {
    const tarea = await db.tareas.get(p.tareaId)
    if (!tarea) throw new Error('No se encontró la tarea productiva vinculada a la parada.')
    await db.tareas.put({ ...tarea, paradas: tarea.paradas.map((item) => item.id === p.id ? p : item) })
  })
  await encolar({ entidad: 'parada', entidadId: p.id, tipo: 'upsert', payload: p })
}

// Borra una tarea planificada (aun NO iniciada). Quita de Dexie y encola el
// delete contra Supabase. La validacion de "no iniciada" la hace quien llama.
export async function eliminarTarea(t: Tarea): Promise<void> {
  await db.tareas.delete(t.id)
  await encolar({ entidad: 'tarea', entidadId: t.id, tipo: 'delete', payload: { id: t.id } })
}

export async function guardarOrden(o: OrdenProduccion): Promise<void> {
  await db.ordenes.put(o)
  await encolar({ entidad: 'orden', entidadId: o.id, tipo: 'upsert', payload: o })
}

// Borra una orden (error de carga). Quien llama valida que NO tenga tareas.
export async function eliminarOrden(o: OrdenProduccion): Promise<void> {
  await db.ordenes.delete(o.id)
  await encolar({ entidad: 'orden', entidadId: o.id, tipo: 'delete', payload: { id: o.id } })
}

export async function guardarSemielaborado(s: Semielaborado): Promise<void> {
  await db.semielaborados.put(s)
  await encolar({ entidad: 'semielaborado', entidadId: s.id, tipo: 'upsert', payload: s })
}

// v1.10: objetivo mensual de produccion por area (ANDON).
export async function guardarObjetivo(o: Objetivo): Promise<void> {
  await db.objetivos.put(o)
  await encolar({ entidad: 'objetivo', entidadId: o.id, tipo: 'upsert', payload: o })
}

// v1.24: tiempo estandar dinamico (asistente de mejora continua).
export async function guardarEstandar(e: TiempoEstandar): Promise<void> {
  await db.estandares.put(e)
  await encolar({ entidad: 'estandar', entidadId: e.id, tipo: 'upsert', payload: e })
}

// v1.27: despacho y embalaje (sector Melany).
export async function guardarDespacho(d: DespachoTrafo): Promise<void> {
  await db.despachos.put(d)
  await encolar({ entidad: 'despacho', entidadId: d.id, tipo: 'upsert', payload: d })
}
export async function eliminarDespacho(d: DespachoTrafo): Promise<void> {
  await db.despachos.delete(d.id)
  await encolar({ entidad: 'despacho', entidadId: d.id, tipo: 'delete', payload: d })
}

// v1.28: fletes / viajes internos (costos de flete).
export async function guardarFlete(f: FleteInterno): Promise<void> {
  await db.fletes.put(f)
  await encolar({ entidad: 'flete', entidadId: f.id, tipo: 'upsert', payload: f })
}
export async function eliminarFlete(f: FleteInterno): Promise<void> {
  await db.fletes.delete(f.id)
  await encolar({ entidad: 'flete', entidadId: f.id, tipo: 'delete', payload: f })
}

// v1.37: laboratorio (cola de ensayos).
export async function guardarLaboratorio(t: TareaLaboratorio): Promise<void> {
  await db.laboratorio.put(t)
  await encolar({ entidad: 'laboratorio', entidadId: t.id, tipo: 'upsert', payload: t })
}
export async function eliminarLaboratorio(t: TareaLaboratorio): Promise<void> {
  await db.laboratorio.delete(t.id)
  await encolar({ entidad: 'laboratorio', entidadId: t.id, tipo: 'delete', payload: t })
}

// ============================================================
// v2.39 — SGO EN SOLO LECTURA (rol Diseño).
// Diseño ve todo SGO pero no crea ni modifica nada. La base ya lo impide (solo
// tiene políticas de SELECT), pero sin este freno la app escribiría primero en
// Dexie y la operación quedaría trabada en la cola con error de permisos: el
// usuario vería un cambio que nunca llega al servidor. Por eso se corta ANTES
// de tocar nada local. App.tsx lo enciende según el rol al iniciar sesión.
// ============================================================
let soloLecturaSGO = false
export function setSoloLecturaSGO(v: boolean): void { soloLecturaSGO = v }
function exigirEscrituraSGO(): void {
  if (soloLecturaSGO || modoSoloLectura) throw new Error('Tu usuario tiene SGO en modo solo lectura: podés consultar, pero no crear ni modificar.')
}

export async function guardarEventoSGO(e: EventoSGO): Promise<void> {
  exigirEscrituraSGO()
  await db.eventosSGO.put(e)
  await encolar({ entidad: 'evento_sgo', entidadId: e.id, tipo: 'upsert', payload: e })
}

export async function eliminarEventoSGO(e: EventoSGO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  exigirPermisoBorradoSGO(usuario)
  await db.transaction('rw', db.eventosSGO, db.accionesSGO, db.ejecucionesControlesSGO, async () => {
    await db.accionesSGO.where('eventoId').equals(e.id).delete()
    await db.ejecucionesControlesSGO.where('eventoId').equals(e.id).modify((ejecucion) => { delete ejecucion.eventoId })
    await db.eventosSGO.delete(e.id)
  })
  await encolar({ entidad: 'evento_sgo', entidadId: e.id, tipo: 'delete', payload: { id: e.id } })
}

export async function guardarAccionSGO(a: AccionSGO): Promise<void> {
  exigirEscrituraSGO()
  await db.accionesSGO.put(a)
  await encolar({ entidad: 'accion_sgo', entidadId: a.id, tipo: 'upsert', payload: a })
}

export async function guardarIndicadorSGO(i: IndicadorSGO): Promise<void> {
  exigirEscrituraSGO()
  await db.indicadoresSGO.put(i)
  await encolar({ entidad: 'indicador_sgo', entidadId: i.id, tipo: 'upsert', payload: i })
}
export async function eliminarIndicadorSGO(i: IndicadorSGO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  exigirPermisoBorradoSGO(usuario)
  await db.medicionesIndicadoresSGO.where('indicadorId').equals(i.id).delete()
  await db.indicadoresSGO.delete(i.id)
  await encolar({ entidad: 'indicador_sgo', entidadId: i.id, tipo: 'delete', payload: { id: i.id } })
}
export async function guardarMedicionIndicadorSGO(m: MedicionIndicadorSGO): Promise<void> {
  exigirEscrituraSGO()
  await db.medicionesIndicadoresSGO.put(m)
  await encolar({ entidad: 'medicion_indicador_sgo', entidadId: m.id, tipo: 'upsert', payload: m })
}
export async function guardarControlProgramadoSGO(c: ControlProgramadoSGO): Promise<void> {
  exigirEscrituraSGO()
  await db.controlesProgramadosSGO.put(c)
  await encolar({ entidad: 'control_programado_sgo', entidadId: c.id, tipo: 'upsert', payload: c })
}
export async function eliminarControlProgramadoSGO(c: ControlProgramadoSGO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  exigirPermisoBorradoSGO(usuario)
  const ejecuciones = await db.ejecucionesControlesSGO.where('controlId').equals(c.id).count()
  if (ejecuciones > 0) {
    throw new Error('Este control tiene ejecuciones históricas y no puede eliminarse. Desactivalo para conservar la trazabilidad.')
  }
  await db.transaction('rw', db.controlesProgramadosSGO, db.eventosSGO, async () => {
    await db.eventosSGO.where('controlId').equals(c.id).modify((evento) => { delete evento.controlId })
    await db.controlesProgramadosSGO.delete(c.id)
  })
  await encolar({ entidad: 'control_programado_sgo', entidadId: c.id, tipo: 'delete', payload: { id: c.id } })
}
export async function retirarControlProgramadoSGO(c: ControlProgramadoSGO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  exigirPermisoBorradoSGO(usuario)
  // Control y outbox se escriben juntos. Usar el registro vigente, no una copia del editor.
  await db.transaction('rw', db.controlesProgramadosSGO, db.syncQueue, async () => {
    const vigente = await db.controlesProgramadosSGO.get(c.id)
    if (!vigente) throw new Error('El control ya no está disponible. Actualizá la agenda.')
    if (!vigente.activo) return
    const retirado = retirarControlDeAgenda(vigente, usuario)
    await db.controlesProgramadosSGO.put(retirado)
    await db.syncQueue.add({ id: crypto.randomUUID(), ts: retirado.actualizadoEn, sincronizado: false,
      entidad: 'control_programado_sgo', entidadId: retirado.id, tipo: 'upsert', payload: retirado })
  })
  await refreshPendientes()
  void procesarCola()
}
export async function guardarEjecucionControlSGO(e: EjecucionControlSGO): Promise<void> {
  exigirEscrituraSGO()
  await db.ejecucionesControlesSGO.put(e)
  await encolar({ entidad: 'ejecucion_control_sgo', entidadId: e.id, tipo: 'upsert', payload: e })
}

export async function guardarActividadAgendaISO(a: ActividadAgendaISO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  exigirPermisoGestionAgendaISO(usuario)
  await db.agendaISO.put(a)
  await encolar({ entidad: 'agenda_iso', entidadId: a.id, tipo: 'upsert', payload: a })
}

export async function eliminarActividadAgendaISO(a: ActividadAgendaISO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  exigirPermisoBorradoSGO(usuario)
  await db.agendaISO.delete(a.id)
  await encolar({ entidad: 'agenda_iso', entidadId: a.id, tipo: 'delete', payload: { id: a.id } })
}

export async function guardarTareaSGO(t: TareaSGO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  const existente = await db.tareasSGO.get(t.id)
  exigirPermisoGuardarTareaSGO(usuario, existente?.asignadoA ?? t.asignadoA, !!existente)
  await db.tareasSGO.put(t)
  await encolar({ entidad: 'tarea_sgo', entidadId: t.id, tipo: 'upsert', payload: t })
}
export async function guardarComentarioTareaSGO(c: ComentarioTareaSGO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  const tarea = await db.tareasSGO.get(c.tareaId)
  if (!tarea) throw new Error('La tarea ya no existe.')
  exigirPermisoGuardarTareaSGO(usuario, tarea.asignadoA, true)
  await db.comentariosTareasSGO.put(c)
  await encolar({ entidad: 'comentario_tarea_sgo', entidadId: c.id, tipo: 'upsert', payload: c })
}

export async function eliminarTareaSGO(t: TareaSGO, usuario: string): Promise<void> {
  exigirEscrituraSGO()
  exigirPermisoBorradoSGO(usuario)
  await db.transaction('rw', db.tareasSGO, db.comentariosTareasSGO, async () => {
    await db.comentariosTareasSGO.where('tareaId').equals(t.id).delete()
    await db.tareasSGO.delete(t.id)
  })
  await encolar({ entidad: 'tarea_sgo', entidadId: t.id, tipo: 'delete', payload: { id: t.id } })
}

// v1.39: plantillas de tareas recurrentes (las administra Giuliano).
export async function guardarPlantilla(p: PlantillaRecurrente): Promise<void> {
  await db.plantillasRecurrentes.put(p)
  await encolar({ entidad: 'plantilla_recurrente', entidadId: p.id, tipo: 'upsert', payload: p })
}
export async function eliminarPlantilla(p: PlantillaRecurrente): Promise<void> {
  await db.plantillasRecurrentes.delete(p.id)
  await encolar({ entidad: 'plantilla_recurrente', entidadId: p.id, tipo: 'delete', payload: p })
}

// v1.17: feriados / dias no laborables (los carga el planificador).
export async function guardarFeriado(f: Feriado): Promise<void> {
  await db.feriados.put(f)
  await recargarFeriadosCalendario()
  await encolar({ entidad: 'feriado', entidadId: f.id, tipo: 'upsert', payload: f })
}
export async function eliminarFeriado(id: string): Promise<void> {
  await db.feriados.delete(id)
  await recargarFeriadosCalendario()
  await encolar({ entidad: 'feriado', entidadId: id, tipo: 'delete', payload: { id } })
}

// v2.12: cortes de luz. Un corte NO se escribe dentro de cada tarea: las paradas
// se derivan de este registro cada vez que se calcula (ver lib/cortesLuz.ts).
// Por eso corregir la hora o borrar un corte recalcula todo al instante, sin
// tocar ninguna tarea ni llenar la cola de sync con 20 escrituras.
export async function recargarCortesLuz(): Promise<void> {
  setCortesLuz(await db.cortesLuz.toArray())
}

export async function guardarCorteLuz(c: CorteLuz): Promise<void> {
  await db.cortesLuz.put(c)
  await recargarCortesLuz()
  await encolar({ entidad: 'corte_luz', entidadId: c.id, tipo: 'upsert', payload: c })
}

export async function eliminarCorteLuz(id: string): Promise<void> {
  await db.cortesLuz.delete(id)
  await recargarCortesLuz()
  await encolar({ entidad: 'corte_luz', entidadId: id, tipo: 'delete', payload: { id } })
}

// v2.04: ausencias por colaborador. Idempotente por `id` (usuario + fecha), así
// marcar dos veces el mismo día no crea dos filas.
export async function guardarAusencia(a: Ausencia): Promise<void> {
  await db.ausencias.put(a)
  await recargarAusenciasCalendario()
  await encolar({ entidad: 'ausencia', entidadId: a.id, tipo: 'upsert', payload: a })
}
export async function eliminarAusencia(id: string): Promise<void> {
  await db.ausencias.delete(id)
  await recargarAusenciasCalendario()
  await encolar({ entidad: 'ausencia', entidadId: id, tipo: 'delete', payload: { id } })
}

// v2.05: alta de un PERIODO (vacaciones, licencia médica, maternidad). Se guarda
// una fila por día hábil: el motor de calendario razona por día, y guardar el
// rango obligaría a expandirlo en cada cálculo de cada tarea.
// Se recarga el calendario UNA sola vez al final, no una vez por día.
export async function guardarAusencias(as: Ausencia[]): Promise<void> {
  if (as.length === 0) return
  await db.ausencias.bulkPut(as)
  await recargarAusenciasCalendario()
  for (const a of as) {
    await encolar({ entidad: 'ausencia', entidadId: a.id, tipo: 'upsert', payload: a })
  }
}

export async function eliminarPeriodoAusencia(periodoId: string): Promise<void> {
  const ids = (await db.ausencias.where('periodoId').equals(periodoId).toArray()).map((a) => a.id)
  if (ids.length === 0) return
  await db.ausencias.bulkDelete(ids)
  await recargarAusenciasCalendario()
  for (const id of ids) {
    await encolar({ entidad: 'ausencia', entidadId: id, tipo: 'delete', payload: { id } })
  }
}

// v1.12: tareas logisticas (organizador de abastecimiento).
export async function guardarTareaLogistica(t: TareaLogistica): Promise<void> {
  await db.tareasLogistica.put(t)
  await encolar({ entidad: 'tarea_logistica', entidadId: t.id, tipo: 'upsert', payload: t })
}
export async function eliminarTareaLogistica(t: TareaLogistica): Promise<void> {
  await db.tareasLogistica.delete(t.id)
  await encolar({ entidad: 'tarea_logistica', entidadId: t.id, tipo: 'delete', payload: { id: t.id } })
}

// v1.13: solicitud logistica (cola de material). id = parada.id.
export async function guardarSolicitudLogistica(s: SolicitudLogistica): Promise<void> {
  await db.solicitudesLogistica.put(s)
  await encolar({ entidad: 'solicitud_logistica', entidadId: s.id, tipo: 'upsert', payload: s })
}

// v2.58: preparación/entrega de materiales de una tarea (id = tarea.id).
/** v2.93: lotes de un componente manual consumido por una tarea. */
export async function guardarLotesConsumo(l: LotesConsumo): Promise<void> {
  await db.lotesConsumo.put(l)
  await encolar({ entidad: 'lotes_consumo', entidadId: l.id, tipo: 'upsert', payload: l })
}

export async function guardarPreparacionMaterial(p: PreparacionMaterial): Promise<void> {
  await db.preparacionesMaterial.put(p)
  await encolar({ entidad: 'preparacion_material', entidadId: p.id, tipo: 'upsert', payload: p })
}
/**
 * v3.01: trae de la nube la entrega de UNA tarea. Lo usa "Iniciar" cuando el
 * equipo todavía no se enteró de que Logística entregó (aviso en vivo perdido).
 * Sin señal no hace nada: queda lo que haya en el equipo.
 */
export async function refrescarPreparacionMaterial(id: string): Promise<void> {
  if (!supabase || !navigator.onLine) return
  try {
    const { data } = await supabase.from('preparaciones_material').select('*').eq('id', id).maybeSingle()
    if (data) await db.preparacionesMaterial.put(preparacionFromRow(data as unknown as PreparacionMaterialRow))
  } catch { /* sin red: se decide con lo local */ }
}
/** "Deshacer" desde En preparación: la tarea vuelve a Por preparar. */
export async function eliminarPreparacionMaterial(id: string): Promise<void> {
  await db.preparacionesMaterial.delete(id)
  await encolar({ entidad: 'preparacion_material', entidadId: id, tipo: 'delete', payload: { id } })
}

// v1.18: mensajes (planificador -> colaborador) + acuse de lectura.
export async function guardarMensaje(m: Mensaje): Promise<void> {
  await db.mensajes.put(m)
  await encolar({ entidad: 'mensaje', entidadId: m.id, tipo: 'upsert', payload: m })
}
export async function eliminarMensaje(id: string): Promise<void> {
  await db.mensajes.delete(id)
  await encolar({ entidad: 'mensaje', entidadId: id, tipo: 'delete', payload: { id } })
}
// Marca un mensaje como leido por un usuario (idempotente por id = mensaje_usuario).
export async function marcarMensajeLeido(mensajeId: string, usuarioId: string): Promise<void> {
  const id = `${mensajeId}_${usuarioId}`
  if (await db.mensajesLectura.get(id)) return // ya estaba leido
  const l: MensajeLectura = { id, mensajeId, usuarioId, leidoEn: new Date().toISOString() }
  await db.mensajesLectura.put(l)
  await encolar({ entidad: 'mensaje_lectura', entidadId: id, tipo: 'upsert', payload: l })
}

// ============================================================
// DISPARADORES DE SINCRONIZACIÓN (v1.71)
//
// El Wi-Fi de la planta (7.000 m²) se cae y vuelve seguido, y `navigator.onLine`
// miente: da `true` con solo estar asociado a un AP, aunque ese AP no tenga
// salida. Por eso no alcanza con escuchar el evento 'online': se reintenta
// también de forma periódica y en los momentos en que el operario vuelve a la
// app, que es cuando más importa que su trabajo suba.
// ============================================================
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    estado = { ...estado, online: true }; emit()
    void procesarCola()
  })
  window.addEventListener('offline', () => {
    estado = { ...estado, online: false }; emit()
  })

  // La tablet vuelve del bloqueo de pantalla o el operario cambia de app:
  // momento ideal para intentar subir lo pendiente.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void procesarCola()
  })
  window.addEventListener('focus', () => void procesarCola())

  // Último intento antes de que se cierre la app. `keepalive` no aplica acá,
  // pero dispara la cola si el navegador todavía da tiempo.
  window.addEventListener('pagehide', () => { void procesarCola() })

  void refreshPendientes()
  setInterval(() => void procesarCola(), 20000)   // reintento periódico
}

// v1.83 — EPP. Mismo patrón que el resto: se escribe en Dexie y la cola sube.
export async function guardarColaboradorEpp(c: ColaboradorEpp): Promise<void> {
  await db.colaboradoresEpp.put(c)
  await encolar({ entidad: 'colaborador_epp', entidadId: c.id, tipo: 'upsert', payload: c })
}
export async function guardarEntregaEpp(e: EntregaEpp): Promise<void> {
  await db.entregasEpp.put(e)
  await encolar({ entidad: 'entrega_epp', entidadId: e.id, tipo: 'upsert', payload: e })
}
/** Deshacer una entrega mal registrada (destildar el casillero). */
export async function eliminarEntregaEpp(e: EntregaEpp): Promise<void> {
  await db.entregasEpp.delete(e.id)
  await encolar({ entidad: 'entrega_epp', entidadId: e.id, tipo: 'delete', payload: { id: e.id } })
}
export async function guardarSolicitudEpp(s: SolicitudEpp): Promise<void> {
  await db.solicitudesEpp.put(s)
  await encolar({ entidad: 'solicitud_epp', entidadId: s.id, tipo: 'upsert', payload: s })
}

// v2.45 — ajustes de HyS al catálogo de EPP.
export async function guardarReglaEpp(g: ReglaEpp): Promise<void> {
  await db.reglasEpp.put(g)
  await encolar({ entidad: 'regla_epp', entidadId: g.id, tipo: 'upsert', payload: g })
}
/** Quitar el ajuste = volver a lo que dice el catálogo (o el puesto). */
export async function eliminarReglaEpp(g: ReglaEpp): Promise<void> {
  await db.reglasEpp.delete(g.id)
  await encolar({ entidad: 'regla_epp', entidadId: g.id, tipo: 'delete', payload: { id: g.id } })
}

// v2.71 — alta / baja / orden del equipo de logística (solo Lorenzo). Nunca se
// borra una persona: la baja es activo = false (ver src/logistica/personal.ts).
export async function guardarPersonalLogistica(p: PersonalLogistica): Promise<void> {
  await db.personalLogistica.put(p)
  await encolar({ entidad: 'personal_logistica', entidadId: p.id, tipo: 'upsert', payload: p })
}

// v2.80 — control de calidad (planilla RIT completada). Offline-first: el
// operario lo completa al finalizar aunque no haya señal.
export async function guardarControlCalidad(c: ControlCalidad): Promise<void> {
  await db.controlesCalidad.put(c)
  await encolar({ entidad: 'control_calidad', entidadId: c.id, tipo: 'upsert', payload: c })
}
