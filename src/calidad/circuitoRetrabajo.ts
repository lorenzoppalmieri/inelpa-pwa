import type { SectorId, Tarea } from '../types'
import { areaDemora, causaLabel, esCausaRetrabajo } from '../types'
import { tiempoNetoMin } from '../lib/kpi'
import { crearDatosRetrabajo, minutosDeParada, RESPONSABLE_INVESTIGACION_RETRABAJO } from '../sgo/retrabajos'
import { areaSGODeSector } from '../sgo/kpiAutomaticos'
import { areaSGOLabel, codigoEventoSGO, type AreaSGOId, type ClasificacionCausaRetrabajoSGO, type EventoSGO } from '../sgo/types'
import { esDefectoDePlanilla, FORM_RETRABAJO, type ControlCalidad } from './controles'

// ============================================================
// v2.91 — CIRCUITO DE RETRABAJOS: OPERARIO -> ENCARGADO -> SGO.
//
// Decisión de Lorenzo (24/12/2026). Antes, marcar una parada de retrabajo abría
// el expediente en SGO al instante, sin causa ni solución. Ahora:
//   1. El OPERARIO marca la parada con su comentario y empieza a resolver.
//   2. Le llega a su ENCARGADO, que registra la causa y cómo se resolvió.
//   3. Recién ahí llega a SGO, completo: causa, comentario, tiempo, máquina y
//      operario.
// El encargado también puede registrar uno que detectó él.
//
// LA LISTA DEL ENCARGADO SALE DE LAS PARADAS, no de un aviso aparte: la parada
// ya tiene causa, comentario, horario, operario y máquina. No hay nada nuevo que
// la tablet tenga que mandar, así que no se puede perder un retrabajo por eso.
//
// Lo que carga el encargado se guarda en `controles_calidad` (formulario
// 'retrabajo'), igual que la Identificación de bobina: misma cola offline,
// mismo tiempo real y sin SQL nuevo. Acá solo hay reglas (se testean solas).
// ============================================================

/** Lo anterior a esto ya se abrió en SGO con el circuito viejo: no se repite. */
export const INICIO_CIRCUITO_ENCARGADO = '2026-12-24T11:00:00.000-03:00'

export const pasaPorEncargado = (iso?: string): boolean => !!iso && Date.parse(iso) >= Date.parse(INICIO_CIRCUITO_ENCARGADO)

/** ¿Esta parada es un retrabajo que primero ve el encargado? */
export const paradaVaAlEncargado = (p: { causa: Parameters<typeof esCausaRetrabajo>[0]; inicio: string }): boolean =>
  esCausaRetrabajo(p.causa) && pasaPorEncargado(p.inicio)

/** ¿Este defecto al finalizar (sector sin planilla) primero lo ve el encargado? */
export const defectoVaAlEncargado = (t: Pick<Tarea, 'calidadOk' | 'defecto' | 'finReal'>): boolean =>
  t.calidadOk === false && !esDefectoDePlanilla(t.defecto) && pasaPorEncargado(t.finReal)

export type OrigenParte = 'parada' | 'defecto' | 'encargado' | 'tarea'
export type EstadoRetrabajo = 'resolviendo' | 'falta_cerrar' | 'enviado' | 'descartado'

export interface CargaEncargado {
  clasificacion: ClasificacionCausaRetrabajoSGO | ''
  causa: string
  areaOrigen: AreaSGOId | ''
  /** Montaje: cómo lo solucionaron. Resto: comentario del encargado. */
  solucion: string
  /** Solo cuando la tablet no lo midió. */
  minutos: string
}
export const CARGA_VACIA: CargaEncargado = { clasificacion: '', causa: '', areaOrigen: '', solucion: '', minutos: '' }

export interface ItemRetrabajo {
  id: string
  origen: OrigenParte
  estado: EstadoRetrabajo
  tarea?: Tarea
  sectorId: SectorId
  modelo: string
  nroSerie?: string
  maquinaId?: string
  operarioId?: string
  detectadoEn: string
  /** Qué marcó el operario ("Retrabajo bobina") o qué vio el encargado. */
  titulo: string
  comentario?: string
  paradaId?: string
  causaId?: string
  /** Minutos de planta medidos por la tablet. undefined = lo carga el encargado. */
  minutosMedidos?: number
  carga: CargaEncargado
  parte?: ControlCalidad
}

export const esMontajeSector = (s: SectorId): boolean => areaDemora(s) === 'montaje'
export const etiquetaSolucion = (s: SectorId): string => (esMontajeSector(s) ? '¿Cómo lo solucionaron?' : 'Comentario del encargado')
export const areaPorDefecto = (s: SectorId): AreaSGOId | '' => areaSGODeSector(s) ?? ''

export const idParteParada = (paradaId: string) => `rt_${paradaId}`
export const idParteDefecto = (tareaId: string) => `rt_def_${tareaId}`

function cargaDe(c: ControlCalidad | undefined, sectorId: SectorId): CargaEncargado {
  const d = c?.datos ?? {}
  return {
    clasificacion: (d.clasificacion ?? '') as CargaEncargado['clasificacion'],
    causa: d.causa ?? '',
    areaOrigen: (d.area_origen ?? areaPorDefecto(sectorId)) as CargaEncargado['areaOrigen'],
    solucion: d.solucion ?? '',
    minutos: d.minutos ?? '',
  }
}

function estadoDe(c: ControlCalidad | undefined, resuelto: boolean): EstadoRetrabajo {
  if (c?.datos.estado === 'enviado') return 'enviado'
  if (c?.datos.estado === 'descartado') return 'descartado'
  return resuelto ? 'falta_cerrar' : 'resolviendo'
}

/** Todos los retrabajos del circuito: paradas, defectos y los del encargado. */
export function itemsRetrabajo(tareas: Tarea[], controles: ControlCalidad[], ahoraISO = new Date().toISOString()): ItemRetrabajo[] {
  const partes = new Map(controles.filter((c) => c.formulario === FORM_RETRABAJO).map((c) => [c.id, c]))
  const porId = new Map(tareas.map((t) => [t.id, t]))
  const out: ItemRetrabajo[] = []
  const deTarea = (t: Tarea) => ({
    tarea: t, sectorId: t.sectorId, modelo: t.modelo, nroSerie: t.nroTransformador || undefined,
    maquinaId: t.maquinaId, operarioId: t.operarioId,
  })

  for (const t of tareas) {
    const suyas = t.paradas.filter((p) => paradaVaAlEncargado(p) && !p.ncDescartada)
    for (const p of suyas) {
      const parte = partes.get(idParteParada(p.id))
      const fin = p.fin ?? t.finReal
      out.push({
        ...deTarea(t), id: idParteParada(p.id), origen: 'parada', estado: estadoDe(parte, !!fin),
        detectadoEn: p.inicio, titulo: causaLabel(p.causa), comentario: p.observacion, paradaId: p.id, causaId: p.causa,
        minutosMedidos: minutosDeParada(p.inicio, fin ?? ahoraISO), carga: cargaDe(parte, t.sectorId), parte,
      })
    }
    // Si la tarea ya tuvo su parada de retrabajo, el defecto final es el mismo caso.
    if (t.tipo !== 'reparacion' && t.estado === 'finalizada' && defectoVaAlEncargado(t) && suyas.length === 0) {
      const parte = partes.get(idParteDefecto(t.id))
      out.push({
        ...deTarea(t), id: idParteDefecto(t.id), origen: 'defecto', estado: estadoDe(parte, true),
        detectadoEn: t.finReal!, titulo: 'Defecto al finalizar', comentario: t.defecto, carga: cargaDe(parte, t.sectorId), parte,
      })
    }
  }

  for (const c of partes.values()) {
    const origen = c.datos.origen as OrigenParte | undefined
    if ((origen !== 'encargado' && origen !== 'tarea') || !c.sectorId) continue
    const correccion = c.datos.tarea_rep ? porId.get(c.datos.tarea_rep) : undefined
    const terminada = correccion?.estado === 'finalizada'
    out.push({
      id: c.id, origen, estado: estadoDe(c, !correccion || terminada),
      tarea: c.tareaId ? porId.get(c.tareaId) : undefined, sectorId: c.sectorId,
      modelo: c.modelo ?? '', nroSerie: c.nroSerie, maquinaId: c.datos.maquina_id, operarioId: c.datos.operario_id,
      detectadoEn: c.completadoEn ?? c.actualizado, titulo: 'Detectado por el encargado', comentario: c.datos.comentario,
      minutosMedidos: correccion && terminada ? tiempoNetoMin(correccion) : undefined, carga: cargaDe(c, c.sectorId), parte: c,
    })
  }
  return out.sort((a, b) => Date.parse(a.detectadoEn) - Date.parse(b.detectadoEn))
}

export const minutosFinales = (it: Pick<ItemRetrabajo, 'minutosMedidos'>, carga: CargaEncargado): number | undefined => {
  if (it.minutosMedidos !== undefined) return it.minutosMedidos
  const n = Number(carga.minutos.replace(',', '.'))
  return carga.minutos.trim() && Number.isFinite(n) && n > 0 ? Math.round(n) : undefined
}

/** Lo que falta para poder mandarlo a SGO. Vacío = se puede. */
export function faltaParaCerrar(it: Pick<ItemRetrabajo, 'estado' | 'sectorId' | 'minutosMedidos'>, carga: CargaEncargado): string[] {
  const f: string[] = []
  if (it.estado === 'resolviendo') f.push('que terminen de resolverlo')
  if (!carga.clasificacion) f.push('tipo de causa')
  if (!carga.causa.trim()) f.push('causa')
  if (!carga.areaOrigen) f.push('área que lo originó')
  if (!carga.solucion.trim()) f.push(esMontajeSector(it.sectorId) ? 'cómo lo solucionaron' : 'comentario')
  if (it.estado !== 'resolviendo' && minutosFinales(it, carga) === undefined) f.push('tiempo')
  return f
}

export interface Nombres { operario?: string; maquina?: string; sector?: string }

/** El registro que guarda el encargado (borrador, enviado o descartado). */
export function armarParte(
  it: ItemRetrabajo, carga: CargaEncargado, nombres: Nombres, usuario: string,
  cambio: { estado: 'abierto' | 'enviado' | 'descartado'; eventoId?: string; motivo?: string },
  ahora = new Date(),
): ControlCalidad {
  const iso = ahora.toISOString()
  const min = minutosFinales(it, carga)
  const datos: Record<string, string> = { ...(it.parte?.datos ?? {}), origen: it.origen, estado: cambio.estado }
  const poner = (k: string, v?: string) => { if (v?.trim()) datos[k] = v.trim(); else delete datos[k] }
  poner('parada_id', it.paradaId)
  poner('titulo', it.titulo)
  poner('comentario', it.comentario)
  poner('operario_id', it.operarioId)
  poner('operario', nombres.operario)
  poner('maquina_id', it.maquinaId)
  poner('maquina', nombres.maquina)
  poner('clasificacion', carga.clasificacion)
  poner('causa', carga.causa)
  poner('area_origen', carga.areaOrigen)
  poner('solucion', carga.solucion)
  // Un tiempo que todavía está corriendo no se guarda como si fuera el final.
  poner('minutos', it.estado === 'resolviendo' ? carga.minutos : min === undefined ? '' : String(min))
  if (cambio.eventoId) datos.evento_id = cambio.eventoId
  if (cambio.motivo) datos.motivo_descarte = cambio.motivo.trim()
  const cerrado = cambio.estado !== 'abierto'
  return {
    id: it.id, formulario: FORM_RETRABAJO, rit: 'Retrabajo', version: '1',
    tareaId: it.tarea?.id ?? it.parte?.tareaId, sectorId: it.sectorId,
    linea: it.sectorId.includes('rural') ? 'rural' : 'distribucion',
    modelo: it.modelo || undefined, nroSerie: it.nroSerie, ot: it.parte?.ot,
    respuestas: {}, datos, resultado: 'ok', itemsNo: 0,
    completadoPor: it.parte?.completadoPor ?? usuario, completadoEn: it.detectadoEn,
    validadoPor: cerrado ? usuario : undefined, validadoEn: cerrado ? iso : undefined,
    actualizado: iso,
  }
}

/** Expediente completo para SGO. */
export function eventoDesdeRetrabajo(
  it: ItemRetrabajo, carga: CargaEncargado, nombres: Nombres, usuario: string, ahora = new Date(), id: string = crypto.randomUUID(),
): EventoSGO {
  const iso = ahora.toISOString()
  const area = areaSGODeSector(it.sectorId)
  const min = minutosFinales(it, carga) ?? 0
  const delEncargado = it.origen === 'encargado' || it.origen === 'tarea'
  // La base admite un solo expediente por parada y uno por defecto final de
  // tarea. Los que registra el encargado no tienen parada: llevan la clave del
  // parte, así una pieza puede tener más de un retrabajo.
  const origen = it.origen === 'defecto' ? 'defecto_final' as const : 'parada_calidad' as const
  return {
    id, codigo: codigoEventoSGO(ahora, id), tipo: 'no_conformidad', pilar: 'calidad',
    titulo: `${delEncargado ? 'Retrabajo detectado por el encargado' : it.titulo} · ${it.modelo || nombres.sector || ''}`.trim(),
    descripcion: [
      it.comentario ? `${delEncargado ? 'Encargado' : 'Operario'}: ${it.comentario}` : '',
      `Causa: ${carga.causa.trim()}`,
      `${esMontajeSector(it.sectorId) ? 'Solución' : 'Comentario del encargado'}: ${carga.solucion.trim()}`,
      `Tiempo: ${min} min · Máquina: ${nombres.maquina ?? '—'} · Operario: ${nombres.operario ?? '—'} · Cerró: ${usuario}`,
    ].filter(Boolean).join('\n'),
    severidad: 'media', estado: 'abierto', areaId: area, areaOrigenId: carga.areaOrigen || area,
    sectorId: it.sectorId, maquinaId: it.maquinaId, ordenId: it.tarea?.ordenId, tareaId: it.tarea?.id,
    paradaId: origen === 'parada_calidad' ? (it.paradaId ?? it.id) : undefined,
    nroSerie: it.nroSerie, modelo: it.modelo || undefined, defectoCodigo: 'OTRO', cantidadAfectada: 1,
    costoDetalle: { material: 0, manoObra: 0, maquina: 0, ensayos: 0, logistica: 0, terceros: 0 }, costoEstimado: 0,
    detectadoEn: it.detectadoEn, detectadoPor: usuario, responsable: RESPONSABLE_INVESTIGACION_RETRABAJO,
    disposicion: 'retrabajo', contencion: carga.solucion.trim(), causaRaiz: carga.causa.trim(),
    // Los plazos de Lara corren desde que LE LLEGA, no desde que pasó en planta.
    retrabajo: crearDatosRetrabajo(origen, iso, {
      operarioId: it.operarioId, operarioNombre: nombres.operario, maquinaNombre: nombres.maquina, sectorNombre: nombres.sector,
      causaId: it.causaId, causaRegistrada: it.titulo, observacionOrigen: it.comentario, minutosRetrabajo: min,
      decisionCalidad: 'investigar', clasificacionCausa: carga.clasificacion || undefined,
      procesoOrigen: areaSGOLabel(carga.areaOrigen || area), procesoDeteccion: areaSGOLabel(area),
      circuito: 'encargado', cerradoPorEncargado: usuario,
    }),
    creadoEn: iso, actualizadoEn: iso,
  }
}

/** Parte nuevo: lo detectó el encargado (o mandó la pieza a corregir). */
export function nuevoItemEncargado(p: {
  sectorId: SectorId; tarea?: Tarea; modelo?: string; maquinaId?: string; operarioId?: string; comentario: string; ahora?: Date
}): ItemRetrabajo {
  return {
    id: `rt_${crypto.randomUUID()}`, origen: 'encargado', estado: 'falta_cerrar', tarea: p.tarea, sectorId: p.sectorId,
    modelo: p.tarea?.modelo ?? p.modelo?.trim() ?? '', nroSerie: p.tarea?.nroTransformador || undefined,
    maquinaId: p.maquinaId, operarioId: p.operarioId, detectadoEn: (p.ahora ?? new Date()).toISOString(),
    titulo: 'Detectado por el encargado', comentario: p.comentario.trim(), carga: cargaDe(undefined, p.sectorId),
  }
}
