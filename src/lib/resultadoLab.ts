import type { TareaLaboratorio } from '../types'
import { idDespachoDeLab } from '../types'
import { db } from '../db/dexie'
import { guardarDespacho, guardarLaboratorio } from '../sync/syncEngine'
import { noConformidadDesdeLaboratorio } from '../sgo/integraciones'
import { despachoDeAprobacion } from './labDespacho'

// ============================================================
// v2.79 — LABORATORIO SIMPLE: APROBADO O RECHAZADO.
//
// La ficha con checklist de 8 ensayos, cálculo de pérdidas, protocolo PDF
// obligatorio y Registro General no se pudo hacer funcionar en planta. Queda
// solo la decisión: el laboratorista marca APROBADO o RECHAZADO.
//
// Lo que SÍ se conserva de antes, porque son los caminos que salen de acá:
//   - APROBADO -> se crea el despacho para Embalaje, con id DERIVADO del de la
//     ficha (desp_<labId>): repetir la acción nunca duplica (v1.48). Si la serie
//     ya está en planta o ya se entregó antes, se avisa (v1.72 / v1.73).
//   - RECHAZADO -> retrabajo con motivo obligatorio: le aparece al planificador
//     en "Retrabajos de laboratorio" y abre la No Conformidad en SGO.
//
// Sin N° de serie no se aprueba ni se rechaza: la serie es la identidad del
// trafo en Despacho, en SGO y en el banner de "Multipliquemos".
// ============================================================

export type ResultadoAccionLab = { ok: true; aviso?: string } | { ok: false; error: string }

const serieDe = (t: Pick<TareaLaboratorio, 'nroSerie'>) => t.nroSerie?.trim() || ''

/** APROBADO: cierra la ficha y libera el trafo a Despacho (idempotente). */
export async function aprobarEnLaboratorio(t: TareaLaboratorio, usuario?: string): Promise<ResultadoAccionLab> {
  if (t.estado === 'finalizada') return { ok: false, error: 'Esta ficha ya tiene resultado.' }
  const serie = serieDe(t)
  if (!serie) return { ok: false, error: 'Falta el N° de serie.' }
  const ahora = new Date().toISOString()

  await guardarLaboratorio({
    ...t, nroSerie: serie, estado: 'finalizada', resultado: 'aprobado',
    finalizada: ahora, finalizadaPor: usuario,
  })

  // Si el despacho de esta ficha ya existe (por id o por vínculo), solo se
  // refresca la serie: no se pisa lo que Embalaje ya haya hecho sobre él.
  const despId = idDespachoDeLab(t.id)
  const existente = (await db.despachos.get(despId)) ?? (await db.despachos.where('laboratorioId').equals(t.id).first())
  if (existente) {
    await guardarDespacho({ ...existente, nroSerie: serie, numerosSerie: [serie], laboratorioId: t.id })
    return { ok: true }
  }
  const [catalogo, despachos] = await Promise.all([db.modelos.toArray(), db.despachos.toArray()])
  const { despacho, aviso } = despachoDeAprobacion(t, serie, catalogo, despachos, ahora, usuario)
  await guardarDespacho(despacho)
  return { ok: true, aviso }
}

/** RECHAZADO: retrabajo con motivo (lo ve el planificador y abre la NC en SGO). */
export async function rechazarEnLaboratorio(t: TareaLaboratorio, motivo: string, usuario?: string): Promise<ResultadoAccionLab> {
  if (t.estado === 'finalizada') return { ok: false, error: 'Esta ficha ya tiene resultado.' }
  const serie = serieDe(t)
  if (!serie) return { ok: false, error: 'Falta el N° de serie.' }
  const m = motivo.trim()
  if (!m) return { ok: false, error: 'Escribí el motivo del rechazo.' }
  const ficha: TareaLaboratorio = {
    ...t, nroSerie: serie, estado: 'finalizada', resultado: 'retrabajo',
    comentario: m, retrabajoResuelto: false,
    finalizada: new Date().toISOString(), finalizadaPor: usuario,
  }
  await guardarLaboratorio(ficha)
  void noConformidadDesdeLaboratorio(ficha, usuario ?? 'laboratorio')
  return { ok: true }
}

/** Fichas viejas que llegaron sin serie: Laboratorio la completa antes de decidir. */
export async function completarSerieLab(t: TareaLaboratorio, serie: string): Promise<ResultadoAccionLab> {
  const s = serie.trim()
  if (!s) return { ok: false, error: 'Escribí el N° de serie.' }
  await guardarLaboratorio({ ...t, nroSerie: s })
  return { ok: true }
}
