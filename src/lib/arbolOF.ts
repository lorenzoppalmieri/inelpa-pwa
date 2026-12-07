import type { OrdenProduccion, SectorId, Tarea } from '../types'
import { areaDemora } from '../types'
import { esOfSap, saldoOfSap } from './saldoOF'
import { sectorSugeridoSap } from './sectorSap'

// ============================================================
// REPARTO DE OF DE SAP POR TRANSFORMADOR (v2.69)
//
// Cuando el MRP de SAP lanza un transformador, genera la OF del transformador
// (la PADRE) y una OF por cada semielaborado (las HIJAS: bobinas, parte
// activa, cuba, tanque, tapa...). Cada hija trae `sapParentDocEntry` = DocEntry
// de la padre. La planificadora tilda la padre, ve todas sus hijas y las va
// repartiendo entre las áreas; lo que ya quedó repartido deja de aparecer.
//
// "Repartido" = la OF no tiene saldo en la etapa del sector que la fabrica
// (mismo saldo de lib/saldoOF que usa "Asignar tarea": un cálculo, una sola
// función). Si SAP no indica el sector (lib/sectorSap), cuenta lo asignado en
// la etapa donde más se haya asignado.
//
// SIN PADRE: según la minuta del 25/11, ~10% de los semielaborados llegan sin
// OF padre (fabricados para stock, o compartidos entre varias OF abiertas). Van
// a un grupo propio para que no queden fuera del reparto. Una hija cuya padre
// todavía no llegó a la PWA también va ahí, hasta que llegue la padre.
// ============================================================

export type OfSap = OrdenProduccion & { itemCode: string }

export interface ItemReparto {
  orden: OfSap
  /** 0 = la OF padre (el transformador); 1 = hija; 2 = nieta... */
  nivel: number
  sectorSugerido?: SectorId
  total: number
  asignado: number
  pendiente: number
}

export interface GrupoReparto {
  /** id de la OF padre, o SIN_PADRE */
  id: string
  padre?: OfSap
  /** La padre (si se reparte) y todas sus descendientes, en orden de fabricación. */
  items: ItemReparto[]
  /** OF del grupo que todavía tienen algo por repartir. */
  pendientes: number
}

export const SIN_PADRE = '__sin_padre__'

/** Orden de las etapas en el piso: lo que se fabrica primero, arriba. */
const ORDEN_SECTOR: Partial<Record<SectorId, number>> = {
  bob_dist_bt: 1, bob_rural_bt: 1, bob_dist_at: 2, bob_rural_at: 2,
  corte_conformado: 3, soldadura_dist: 4, soldadura_rural: 4,
  montaje_pa_dist: 5, montaje_pa_rural: 5, lavado_pintura: 6,
  montaje_po_dist: 7, montaje_po_rural: 7,
}
const rangoSector = (s?: SectorId) => (s ? ORDEN_SECTOR[s] ?? 8 : 9)

/** Cuánto falta repartir de una OF de SAP. */
export function pendienteDeReparto(o: OfSap, tareas: Tarea[]): { sectorSugerido?: SectorId; total: number; asignado: number; pendiente: number } {
  const sectorSugerido = sectorSugeridoSap(o.itemCode, o.linea)
  if (sectorSugerido) {
    const s = saldoOfSap(o, sectorSugerido, tareas)
    return { sectorSugerido, total: s.total, asignado: s.asignado, pendiente: s.restante }
  }
  // Sin sector conocido: la etapa donde más se haya asignado.
  const porArea = new Map<string, number>()
  for (const t of tareas) {
    if (t.ordenId !== o.id || t.componenteCodigo !== o.itemCode) continue
    const a = areaDemora(t.sectorId)
    porArea.set(a, (porArea.get(a) ?? 0) + (Number(t.cantidad) > 0 ? Number(t.cantidad) : 1))
  }
  const asignado = Math.max(0, ...porArea.values())
  // v2.74: OF con decimales (kg / m): redondeo para que 310.72 - 310.72 dé 0 y no 1e-13.
  const pendiente = Math.max(0, Math.round((o.cantidad - asignado) * 1000) / 1000)
  return { total: o.cantidad, asignado, pendiente }
}

/** ¿El artículo es un transformador terminado? (su OF es una padre aunque no tenga hijas) */
function esTransformador(o: OfSap): boolean {
  const s = sectorSugeridoSap(o.itemCode, o.linea)
  return s === 'montaje_po_dist' || s === 'montaje_po_rural'
}

/**
 * Arma los grupos de reparto: una por OF padre (con todas sus descendientes) y
 * uno final con las OF sin padre. Solo OF de SAP; las cargadas a mano no
 * participan (se siguen asignando como siempre).
 */
export function gruposReparto(ordenes: OrdenProduccion[], tareas: Tarea[]): GrupoReparto[] {
  const sap = ordenes.filter(esOfSap) as OfSap[]
  const porDocEntry = new Map<number, OfSap>()
  for (const o of sap) if (o.sapDocEntry != null) porDocEntry.set(o.sapDocEntry, o)

  const hijasDe = new Map<number, OfSap[]>()
  for (const o of sap) {
    const p = o.sapParentDocEntry
    if (p == null || p === o.sapDocEntry || !porDocEntry.has(p)) continue
    const arr = hijasDe.get(p) ?? []
    arr.push(o)
    hijasDe.set(p, arr)
  }
  const raices = sap.filter((o) => o.sapParentDocEntry == null || o.sapParentDocEntry === o.sapDocEntry || !porDocEntry.has(o.sapParentDocEntry))

  const item = (o: OfSap, nivel: number): ItemReparto => ({ orden: o, nivel, ...pendienteDeReparto(o, tareas) })
  const ordenarHermanas = (a: OfSap, b: OfSap) =>
    rangoSector(sectorSugeridoSap(a.itemCode, a.linea)) - rangoSector(sectorSugeridoSap(b.itemCode, b.linea))
    || a.itemCode.localeCompare(b.itemCode)

  const grupos: GrupoReparto[] = []
  const sueltas: ItemReparto[] = []
  for (const r of raices) {
    const descendientes: ItemReparto[] = []
    const vistos = new Set<string>([r.id])          // corta ciclos si SAP mandara un vínculo circular
    const bajar = (o: OfSap, nivel: number) => {
      for (const h of [...(hijasDe.get(o.sapDocEntry as number) ?? [])].sort(ordenarHermanas)) {
        if (vistos.has(h.id)) continue
        vistos.add(h.id)
        descendientes.push(item(h, nivel))
        bajar(h, nivel + 1)
      }
    }
    if (r.sapDocEntry != null) bajar(r, 1)

    if (descendientes.length === 0 && !esTransformador(r)) { sueltas.push(item(r, 0)); continue }
    // La padre se reparte al final (Montaje PO), después de sus hijas.
    const items = [...descendientes, item(r, 0)]
    grupos.push({ id: r.id, padre: r, items, pendientes: items.filter((i) => i.pendiente > 0).length })
  }

  // Lo que se entrega antes, primero.
  grupos.sort((a, b) => (a.padre?.fechaEntrega || '9999').localeCompare(b.padre?.fechaEntrega || '9999')
    || (a.padre?.nroOrden ?? '').localeCompare(b.padre?.nroOrden ?? '', 'es', { numeric: true }))
  if (sueltas.length) {
    sueltas.sort((a, b) => rangoSector(a.sectorSugerido) - rangoSector(b.sectorSugerido) || a.orden.itemCode.localeCompare(b.orden.itemCode))
    grupos.push({ id: SIN_PADRE, items: sueltas, pendientes: sueltas.filter((i) => i.pendiente > 0).length })
  }
  return grupos
}

/** OF padre (raíz) de una OF de SAP, para mostrar la trazabilidad en la tarea. undefined si no tiene. */
export function ofPadreDe(o: OrdenProduccion | undefined, ordenes: OrdenProduccion[]): OrdenProduccion | undefined {
  if (!o || o.sapParentDocEntry == null) return undefined
  const porDocEntry = new Map(ordenes.filter((x) => x.sapDocEntry != null).map((x) => [x.sapDocEntry as number, x]))
  let actual: OrdenProduccion | undefined = porDocEntry.get(o.sapParentDocEntry)
  const vistos = new Set<string>([o.id])
  while (actual && actual.sapParentDocEntry != null && porDocEntry.has(actual.sapParentDocEntry) && !vistos.has(actual.id)) {
    vistos.add(actual.id)
    actual = porDocEntry.get(actual.sapParentDocEntry)
  }
  return actual && actual.id !== o.id ? actual : undefined
}
