import type { SectorId, Tarea } from '../types'
import type { ControlCalidad } from './controles'

// ============================================================
// v2.84 — "IDENTIFICACIÓN DE BOBINA" (registro de Bobinado, en digital).
//
// Una tarjeta por bobina, en tres etapas sobre el MISMO registro:
//   1. BT: al finalizar una tarea de Bobinado BT, el operario carga su renglón
//      (operario/s, código, versión, fase) y firma. Queda "Pendiente de AT".
//   2. AT: al finalizar una tarea de Bobinado AT, el operario ELIGE de la lista
//      la tarjeta pendiente de esa bobina (por modelo y código) y completa su
//      renglón. Queda "Pendiente de control" y le aparece al encargado.
//   3. Encargado de Bobinado: controla, carga Medida Ext. (y relación si
//      corresponde), observa y firma. Queda "Aprobada".
//
// La tarea se finaliza ANTES (no frena el cronómetro); la tarjeta se completa
// después. Si no la completa, queda como pendiente en su tablet.
// Firma = usuario logueado + fecha/hora (decisión de Lorenzo, sin PIN).
//
// Se guarda en la tabla controles_calidad (formulario 'ident_bobina'): misma
// sincronización offline, mismo tiempo real. Los campos van planos en `datos`.
// ============================================================

export const FORM_BOBINA = 'ident_bobina' as const
/** Las tareas terminadas antes de esto no piden tarjeta. */
export const INICIO_IDENT_BOBINA = '2026-12-22'

export type EtapaBobina = 'bt' | 'at'
export type EstadoBobina = 'pendiente_at' | 'pendiente_control' | 'aprobada'
export const ESTADO_BOBINA_LABEL: Record<EstadoBobina, string> = {
  pendiente_at: 'Pendiente de AT',
  pendiente_control: 'Pendiente de control (encargado)',
  aprobada: 'Aprobada',
}

export interface RenglonBobina {
  operarios: string
  codigo: string
  version: string
  fase: string
  obs?: string
}

export const SECTORES_BT: SectorId[] = ['bob_dist_bt', 'bob_rural_bt']
export const SECTORES_AT: SectorId[] = ['bob_dist_at', 'bob_rural_at']

export function etapaDeSector(s: SectorId): EtapaBobina | null {
  if (SECTORES_BT.includes(s)) return 'bt'
  if (SECTORES_AT.includes(s)) return 'at'
  return null
}

/** ¿Esta tarea terminada tiene que cargar tarjeta de bobina? */
export function pideTarjeta(t: Pick<Tarea, 'sectorId' | 'estado' | 'tipo' | 'finReal'>): EtapaBobina | null {
  if (t.estado !== 'finalizada' || t.tipo === 'reparacion') return null
  if (!t.finReal || t.finReal.slice(0, 10) < INICIO_IDENT_BOBINA) return null
  return etapaDeSector(t.sectorId)
}

export const esTarjetaBobina = (c: ControlCalidad) => c.formulario === FORM_BOBINA

export function estadoBobina(c: ControlCalidad): EstadoBobina {
  if (c.validadoEn) return 'aprobada'
  if (c.datos.at_firma_en) return 'pendiente_control'
  return 'pendiente_at'
}

export function renglon(c: ControlCalidad, e: EtapaBobina): (RenglonBobina & { firmaPor?: string; firmaNombre?: string; firmaEn?: string; tareaId?: string }) | null {
  const d = c.datos
  if (!d[`${e}_firma_en`]) return null
  return {
    operarios: d[`${e}_operarios`] ?? '', codigo: d[`${e}_codigo`] ?? '', version: d[`${e}_version`] ?? '',
    fase: d[`${e}_fase`] ?? '', obs: d[`${e}_obs`], firmaPor: d[`${e}_firma_por`], firmaNombre: d[`${e}_firma_nombre`],
    firmaEn: d[`${e}_firma_en`], tareaId: d[`${e}_tarea`],
  }
}

/** Lo que falta en un renglón (vacío = se puede firmar). */
export function faltantesRenglon(r: RenglonBobina): string[] {
  const f: string[] = []
  if (!r.operarios.trim()) f.push('Operario')
  if (!r.codigo.trim()) f.push('Código')
  if (!r.version.trim()) f.push('Versión')
  if (!['1', '2', '3'].includes(r.fase)) f.push('N° de fase')
  return f
}

function camposRenglon(e: EtapaBobina, r: RenglonBobina, tareaId: string, firmaPor: string, firmaNombre: string, ahora: string): Record<string, string> {
  const out: Record<string, string> = {
    [`${e}_operarios`]: r.operarios.trim(), [`${e}_codigo`]: r.codigo.trim(), [`${e}_version`]: r.version.trim(),
    [`${e}_fase`]: r.fase, [`${e}_tarea`]: tareaId,
    [`${e}_firma_por`]: firmaPor, [`${e}_firma_nombre`]: firmaNombre, [`${e}_firma_en`]: ahora,
  }
  if (r.obs?.trim()) out[`${e}_obs`] = r.obs.trim()
  return out
}

/** Etapa 1: tarjeta nueva desde una tarea de BT. */
export function nuevaTarjetaBT(p: {
  tarea: Pick<Tarea, 'id' | 'sectorId' | 'modelo' | 'nroTransformador'>
  ot?: string
  material?: string
  r: RenglonBobina
  firmaPor: string
  firmaNombre: string
  ahora?: Date
}): ControlCalidad {
  const ahora = (p.ahora ?? new Date()).toISOString()
  return {
    id: crypto.randomUUID(),
    formulario: FORM_BOBINA, rit: 'Identificación de bobina', version: '1',
    tareaId: p.tarea.id, sectorId: p.tarea.sectorId,
    linea: p.tarea.sectorId.includes('rural') ? 'rural' : 'distribucion',
    modelo: p.tarea.modelo, nroSerie: p.tarea.nroTransformador || undefined, ot: p.ot,
    respuestas: {},
    datos: { ...(p.material ? { material: p.material } : {}), ...camposRenglon('bt', p.r, p.tarea.id, p.firmaPor, p.firmaNombre, ahora) },
    resultado: 'ok', itemsNo: 0,
    completadoPor: p.firmaPor, completadoEn: ahora, actualizado: ahora,
  }
}

/** Etapa 2: el operario de AT completa su renglón en la tarjeta existente. */
export function completarAT(c: ControlCalidad, p: {
  tareaId: string
  r: RenglonBobina
  relacion?: { f1?: string; f2?: string; f3?: string }
  firmaPor: string
  firmaNombre: string
  ahora?: Date
}): ControlCalidad {
  const ahora = (p.ahora ?? new Date()).toISOString()
  return {
    ...c,
    datos: { ...c.datos, ...camposRenglon('at', p.r, p.tareaId, p.firmaPor, p.firmaNombre, ahora), ...relacionACampos(p.relacion) },
    actualizado: ahora,
  }
}

/** Etapa 3: control y firma del Encargado de Bobinado. */
export function aprobarTarjeta(c: ControlCalidad, p: {
  medidaExt: string
  relacion?: { f1?: string; f2?: string; f3?: string }
  obs?: string
  usuario: string
  ahora?: Date
}): ControlCalidad {
  const ahora = (p.ahora ?? new Date()).toISOString()
  return {
    ...c,
    datos: { ...c.datos, medida_ext: p.medidaExt.trim(), ...relacionACampos(p.relacion) },
    obsEncargado: p.obs?.trim() || undefined,
    validadoPor: p.usuario, validadoEn: ahora, actualizado: ahora,
  }
}

function relacionACampos(r?: { f1?: string; f2?: string; f3?: string }): Record<string, string> {
  const out: Record<string, string> = {}
  if (r?.f1?.trim()) out.rel_1 = r.f1.trim()
  if (r?.f2?.trim()) out.rel_2 = r.f2.trim()
  if (r?.f3?.trim()) out.rel_3 = r.f3.trim()
  return out
}

/** Tarjetas cargadas desde una tarea (BT las crea, AT las completa). */
export function tarjetasDeTarea(controles: ControlCalidad[], t: Pick<Tarea, 'id' | 'sectorId'>): ControlCalidad[] {
  const e = etapaDeSector(t.sectorId)
  if (!e) return []
  return controles.filter((c) => esTarjetaBobina(c) && (e === 'bt' ? c.datos.bt_tarea === t.id : c.datos.at_tarea === t.id))
}

/** Tarjetas esperando AT; las del mismo modelo primero. */
export function pendientesDeAT(controles: ControlCalidad[], modelo?: string): ControlCalidad[] {
  return controles
    .filter((c) => esTarjetaBobina(c) && estadoBobina(c) === 'pendiente_at')
    .sort((a, b) => (Number(b.modelo === modelo) - Number(a.modelo === modelo)) || ((a.completadoEn ?? '') < (b.completadoEn ?? '') ? -1 : 1))
}

/** Material de la planilla (Al / Cu) a partir del material del modelo/OF. */
export function materialCorto(m?: string | null): string | undefined {
  if (m === 'aluminio') return 'Al'
  if (m === 'cobre') return 'Cu'
  return undefined
}
