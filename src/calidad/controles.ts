import type { CategoriaComponente, LineaProduccion, SectorId, Tarea } from '../types'
import { esReparacion } from '../types'
import { formularioPorId, itemsDe, type FormularioCalidad, type FormularioId, type ItemCalidad } from './formularios'

// ============================================================
// v2.80 — CONTROLES DE CALIDAD (modelo y reglas).
//
// Un control = una planilla completada. Tres orígenes:
//   1. El COLABORADOR, al finalizar su tarea (Herrería tapa/tanque y cuba,
//      Lavado y Pintura, Parte Activa, Encubado). Uno por tarea: el id sale de
//      la tarea (cc_<tareaId>), así reabrir y volver a finalizar reescribe el
//      mismo control en vez de duplicarlo.
//   2. El ENCARGADO DE MONTAJE, en el control final del trafo.
//   3. PRODUCTO TERMINADO (Despacho), la otra columna del control final.
// El control final son DOS filas (una por columna) y no una: si fueran la misma
// fila, el que guarda con una copia vieja le borraría la columna al otro.
//
// Un "No" no frena nada (decisión de Lorenzo): la tarea finaliza con defecto y
// le llega al encargado. v2.85: ya NO abre SGO solo; el encargado decide punto
// por punto cuáles van a retrabajo.
// v2.91: las planillas de sección las controla el OPERARIO. El encargado ya no
// firma las que están bien: solo ve las que tienen algún No, las resuelve él y
// eso no va a SGO.
// ============================================================

export type RespuestaItem = 'ok' | 'no' | 'na'
/** v2.85: qué decidió el encargado sobre un punto en No. */
export type DecisionNo = 'retrabajo' | 'observacion'
export interface RespuestaCalidad {
  /** 'na' = No aplica: no es OK ni defecto, y nunca va a retrabajo. */
  r: RespuestaItem
  obs?: string
  dec?: DecisionNo
  /** Aclaración del encargado ("se corrigió en el momento"). */
  decObs?: string
}

// v2.85 — Un No ya no abre SGO solo: lo decide el encargado. Los controles
// hechos con este circuito llevan esta marca en `datos`. Los que no la tienen
// son anteriores: su expediente de SGO ya se abrió automáticamente, así que al
// mandarlos a retrabajo no hay que abrir otro.
export const MARCA_CIRCUITO = 'circuito_no'
export const CIRCUITO_ENCARGADO = 'encargado'
export const decideElEncargado = (c?: Pick<ControlCalidad, 'datos'>): boolean => c?.datos[MARCA_CIRCUITO] === CIRCUITO_ENCARGADO
export type EtapaFinal = 'montaje' | 'pt'
/** v2.91: parte de retrabajo que completa el encargado (ver circuitoRetrabajo.ts). */
export const FORM_RETRABAJO = 'retrabajo' as const

export interface ControlCalidad {
  id: string
  /** v2.84: 'ident_bobina' = tarjeta de Identificación de bobina (ver calidad/bobinas.ts). */
  formulario: FormularioId | 'ident_bobina' | typeof FORM_RETRABAJO
  rit: string
  version: string
  /** Solo control final: qué columna es. */
  etapa?: EtapaFinal
  tareaId?: string
  laboratorioId?: string
  despachoId?: string
  sectorId?: SectorId
  linea?: LineaProduccion
  modelo?: string
  nroSerie?: string
  ot?: string
  respuestas: Record<string, RespuestaCalidad>
  /** Encabezado y mediciones (códigos de bobina, espesores, horarios...). */
  datos: Record<string, string>
  resultado: 'ok' | 'con_no'
  itemsNo: number
  completadoPor?: string
  completadoEn?: string
  validadoPor?: string
  validadoEn?: string
  obsEncargado?: string
  // v2.82: el encargado mandó la pieza a retrabajo (en vez de firmarla).
  retrabajoTareaId?: string
  retrabajoPor?: string
  retrabajoEn?: string
  retrabajoMotivo?: string
  actualizado: string
}

export const ETAPA_FINAL_LABEL: Record<EtapaFinal, string> = {
  montaje: 'Encargado de Montaje',
  pt: 'Producto Terminado',
}

// ------------------------------------------------------------
// Qué planilla corresponde
// ------------------------------------------------------------

/**
 * Planilla que tiene que completar el colaborador al finalizar la tarea.
 * - null: el sector no tiene planilla (sigue el "¿la pieza está OK?" de siempre).
 * - 'elegir_herreria': Soldadura Distribución con una pieza que el catálogo no
 *   identifica como tapa/tanque o cuba (p. ej. un artículo de SAP): elige el
 *   colaborador.
 * Las reparaciones no llevan planilla: el registro es de producción.
 */
export function formularioParaTarea(
  t: Pick<Tarea, 'sectorId' | 'tipo'>,
  categoria?: CategoriaComponente,
): FormularioId | 'elegir_herreria' | null {
  if (esReparacion(t)) return null
  switch (t.sectorId) {
    case 'soldadura_dist':
      if (categoria === 'herreria_cuba') return 'herr_cuba'
      if (categoria === 'herreria_tapa' || categoria === 'herreria_tanque') return 'herr_tapa_tanque'
      return 'elegir_herreria'
    case 'lavado_pintura': return 'lavado_pintura'
    case 'montaje_pa_dist': return 'pa_dist'
    case 'montaje_pa_rural': return 'pa_rural'
    case 'montaje_po_dist': return 'enc_dist'
    case 'montaje_po_rural': return 'enc_rural'
    default: return null
  }
}

export function formularioFinal(linea?: LineaProduccion): FormularioId {
  return linea === 'rural' ? 'final_rural' : 'final_dist'
}

export const idControlTarea = (tareaId: string) => `cc_${tareaId}`
/** `ref` = id de la ficha de laboratorio del trafo (o del despacho si no tiene). */
export const idControlFinal = (etapa: EtapaFinal, ref: string) => `cf_${etapa}_${ref}`

// ------------------------------------------------------------
// Respuestas, faltantes y resultado
// ------------------------------------------------------------

/** Valor numérico tipeado ("38,5" o "38.5"). undefined si no es un número. */
export function numero(v: string | undefined): number | undefined {
  if (v == null || v.trim() === '') return undefined
  const n = Number(v.replace(',', '.'))
  return Number.isFinite(n) ? n : undefined
}

/** Para un punto medible, el OK/No sale del valor; para el resto, de lo marcado. */
export function respuestaEfectiva(
  item: ItemCalidad,
  respuestas: Record<string, RespuestaCalidad>,
  datos: Record<string, string>,
): RespuestaItem | undefined {
  // "No aplica" vale para cualquier punto, también para los que se miden.
  if (respuestas[item.cod]?.r === 'na') return 'na'
  if (item.medicion) {
    const v = numero(datos[item.medicion.campo])
    if (v === undefined) return undefined
    const { nominal, tolMenos, tolMas } = item.medicion
    return v >= nominal - tolMenos && v <= nominal + tolMas ? 'ok' : 'no'
  }
  return respuestas[item.cod]?.r
}

/** Lo que falta para poder guardar. Vacío = se puede guardar. */
export function faltantes(
  f: FormularioCalidad,
  respuestas: Record<string, RespuestaCalidad>,
  datos: Record<string, string>,
): string[] {
  const out: string[] = []
  // Si ninguna medición aplica, no hay instrumento que declarar.
  const medibles = itemsDe(f).filter((it) => it.medicion)
  const sinMediciones = medibles.length > 0 && medibles.every((it) => respuestas[it.cod]?.r === 'na')
  for (const c of f.campos) {
    if (c.key === 'instrumento' && sinMediciones) continue
    if (c.obligatorio && !datos[c.key]?.trim()) out.push(c.etiqueta)
  }
  for (const it of itemsDe(f)) {
    const r = respuestaEfectiva(it, respuestas, datos)
    if (!r) { out.push(it.medicion ? `${it.cod} (valor medido)` : it.cod); continue }
    // Un "No" sin explicación no le sirve a nadie: ni al encargado ni a SGO.
    if (r === 'no' && !it.medicion && !respuestas[it.cod]?.obs?.trim()) out.push(`${it.cod} (observación del No)`)
  }
  return out
}

export interface ItemNo { cod: string; texto: string; obs?: string }

export function resumenControl(
  f: FormularioCalidad,
  respuestas: Record<string, RespuestaCalidad>,
  datos: Record<string, string>,
): { resultado: 'ok' | 'con_no'; noItems: ItemNo[] } {
  const noItems: ItemNo[] = []
  for (const it of itemsDe(f)) {
    if (respuestaEfectiva(it, respuestas, datos) !== 'no') continue
    const obs = it.medicion
      ? `medido ${datos[it.medicion.campo]} ${it.medicion.unidad} (tolerancia ${it.medicion.nominal - it.medicion.tolMenos}–${it.medicion.nominal + it.medicion.tolMas})`
      : respuestas[it.cod]?.obs?.trim()
    noItems.push({ cod: it.cod, texto: it.texto, obs })
  }
  return { resultado: noItems.length ? 'con_no' : 'ok', noItems }
}

/** Texto de defecto de la tarea (lo que lee el encargado y la NC de SGO). */
export function textoDefecto(f: FormularioCalidad, noItems: ItemNo[]): string | undefined {
  if (!noItems.length) return undefined
  const lista = noItems.map((n) => `${n.cod} ${n.texto}${n.obs ? ` — ${n.obs}` : ''}`).join('; ')
  return `Control de calidad (${f.rit}): ${lista}`
}

/** ¿El defecto de la tarea salió de una planilla? (esos los decide el encargado) */
export function esDefectoDePlanilla(defecto?: string): boolean {
  return /^Control de calidad \(R\.I\.T\./.test(defecto ?? '')
}

/** Guarda las respuestas de los puntos medibles ya resueltas (para el registro). */
export function respuestasFinales(
  f: FormularioCalidad,
  respuestas: Record<string, RespuestaCalidad>,
  datos: Record<string, string>,
): Record<string, RespuestaCalidad> {
  const out: Record<string, RespuestaCalidad> = {}
  for (const it of itemsDe(f)) {
    const r = respuestaEfectiva(it, respuestas, datos)
    if (!r) continue
    const obs = respuestas[it.cod]?.obs?.trim()
    out[it.cod] = obs ? { r, obs } : { r }
  }
  return out
}

/** ¿Fue a retrabajo ESTE control? (si la tarea se reabrió y se volvió a
 *  completar la planilla, el retrabajo anterior ya no cuenta) */
export function enRetrabajo(c: ControlCalidad): boolean {
  return !!c.retrabajoEn && (!c.completadoEn || Date.parse(c.retrabajoEn) >= Date.parse(c.completadoEn))
}

/**
 * ¿Espera al encargado? Solo si tiene algún No (v2.91, decisión de Lorenzo: el
 * control de secciones lo hacen los operarios, no los encargados). Los N/A no
 * cuentan. Las de Montaje anteriores a la v2.85 ya abrieron su caso en SGO.
 */
export function porValidar(c: ControlCalidad): boolean {
  const f = formularioPorId(c.formulario)
  if (!f || c.validadoEn || enRetrabajo(c)) return false
  return !c.etapa && c.itemsNo > 0 && (f.requiereValidacion || decideElEncargado(c))
}

/** Aplica las decisiones del encargado sobre los puntos en No. */
export function aplicarDecisiones(
  respuestas: Record<string, RespuestaCalidad>,
  decisiones: Record<string, { dec?: DecisionNo; decObs?: string }>,
): Record<string, RespuestaCalidad> {
  return Object.fromEntries(Object.entries(respuestas).map(([cod, r]) => {
    const d = decisiones[cod]
    if (r.r !== 'no' || !d?.dec) return [cod, r]
    const decObs = d.decObs?.trim()
    return [cod, { ...r, dec: d.dec, ...(decObs ? { decObs } : {}) }]
  }))
}

// ------------------------------------------------------------
// Fila de Supabase
// ------------------------------------------------------------

export interface ControlCalidadRow {
  id: string
  formulario: string
  rit: string
  version: string
  etapa: string | null
  tarea_id: string | null
  laboratorio_id: string | null
  despacho_id: string | null
  sector_id: string | null
  linea: string | null
  modelo: string | null
  nro_serie: string | null
  ot: string | null
  respuestas: Record<string, RespuestaCalidad> | null
  datos: Record<string, string> | null
  resultado: string
  items_no: number | null
  completado_por: string | null
  completado_en: string | null
  validado_por: string | null
  validado_en: string | null
  obs_encargado: string | null
  // v2.82 — opcionales: si el SQL v2.82 no se corrió, no se mandan (ver toRow).
  retrabajo_tarea_id?: string | null
  retrabajo_por?: string | null
  retrabajo_en?: string | null
  retrabajo_motivo?: string | null
  actualizado_en: string | null
}

const u = <T>(v: T | null | undefined): T | undefined => (v == null ? undefined : v)

export function controlCalidadFromRow(r: ControlCalidadRow): ControlCalidad {
  return {
    id: r.id,
    formulario: r.formulario as ControlCalidad['formulario'],
    rit: r.rit,
    version: r.version,
    etapa: (u(r.etapa) as EtapaFinal | undefined),
    tareaId: u(r.tarea_id),
    laboratorioId: u(r.laboratorio_id),
    despachoId: u(r.despacho_id),
    sectorId: u(r.sector_id) as SectorId | undefined,
    linea: u(r.linea) as LineaProduccion | undefined,
    modelo: u(r.modelo),
    nroSerie: u(r.nro_serie),
    ot: u(r.ot),
    respuestas: r.respuestas ?? {},
    datos: r.datos ?? {},
    resultado: r.resultado === 'con_no' ? 'con_no' : 'ok',
    itemsNo: r.items_no ?? 0,
    completadoPor: u(r.completado_por),
    completadoEn: u(r.completado_en),
    validadoPor: u(r.validado_por),
    validadoEn: u(r.validado_en),
    obsEncargado: u(r.obs_encargado),
    retrabajoTareaId: u(r.retrabajo_tarea_id),
    retrabajoPor: u(r.retrabajo_por),
    retrabajoEn: u(r.retrabajo_en),
    retrabajoMotivo: u(r.retrabajo_motivo),
    actualizado: r.actualizado_en ?? new Date().toISOString(),
  }
}

export function controlCalidadToRow(c: ControlCalidad): ControlCalidadRow {
  return {
    id: c.id,
    formulario: c.formulario,
    rit: c.rit,
    version: c.version,
    etapa: c.etapa ?? null,
    tarea_id: c.tareaId ?? null,
    laboratorio_id: c.laboratorioId ?? null,
    despacho_id: c.despachoId ?? null,
    sector_id: c.sectorId ?? null,
    linea: c.linea ?? null,
    modelo: c.modelo ?? null,
    nro_serie: c.nroSerie ?? null,
    ot: c.ot ?? null,
    respuestas: c.respuestas,
    datos: c.datos,
    resultado: c.resultado,
    items_no: c.itemsNo,
    completado_por: c.completadoPor ?? null,
    completado_en: c.completadoEn ?? null,
    validado_por: c.validadoPor ?? null,
    validado_en: c.validadoEn ?? null,
    obs_encargado: c.obsEncargado ?? null,
    // Las columnas de retrabajo (SQL v2.82) se mandan solo si hay retrabajo:
    // así un control común se sigue guardando aunque esa base no tenga el SQL.
    ...(c.retrabajoEn ? {
      retrabajo_tarea_id: c.retrabajoTareaId ?? null,
      retrabajo_por: c.retrabajoPor ?? null,
      retrabajo_en: c.retrabajoEn,
      retrabajo_motivo: c.retrabajoMotivo ?? null,
    } : {}),
    actualizado_en: c.actualizado,
  }
}
