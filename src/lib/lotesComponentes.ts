import type { ComponenteConLote, LoteUsado, LotesConsumo, Tarea } from '../types'
import { MAX_LOTE, validarLote } from './loteProducido'
import { cantidadTarea } from './saldoOF'
import { componentePorCodigo } from '../data/catalogo'

// ============================================================
// v2.93 — LOTES DE LOS COMPONENTES DE EMISIÓN MANUAL
//
// SAP no acepta la emisión de un componente con lote si no se le dice cuál. Lo
// carga LOGÍSTICA en la PWA, para todos los componentes (insumos y
// semielaborados). Regla de Lorenzo (28/12/2026): la EMISIÓN es siempre y solo de
// Logística; el RECIBO (lote de la pieza fabricada), siempre y solo del operario.
// Qué componentes son lo lee el worker de SAP (sap_of_componentes): acá no se
// adivina. Si la OF todavía no se leyó, no se pide nada.
// ============================================================

const red = (n: number) => Math.round(n * 1000) / 1000

export const idLotesConsumo = (tareaId: string, itemCode: string) => `${tareaId}|${itemCode}`

export interface ComponentePedido extends ComponenteConLote {
  /** Receta × cantidad de la tarea. */
  necesita: number
}

/** Componentes de los que hay que cargar lote en esta tarea. */
export function componentesPedidos(lineas: ComponenteConLote[] | undefined, tarea: Pick<Tarea, 'cantidad'>): ComponentePedido[] {
  const m = new Map<string, ComponentePedido>()
  for (const l of lineas ?? []) {
    const necesita = red(l.porUnidad * cantidadTarea(tarea))
    const prev = m.get(l.itemCode)
    if (prev) prev.necesita = red(prev.necesita + necesita)
    else m.set(l.itemCode, { ...l, necesita })
  }
  return [...m.values()]
}

/** Los que todavía no tienen lote cargado. */
export function componentesSinLote(pedidos: ComponentePedido[], cargados: LotesConsumo[]): ComponentePedido[] {
  const con = new Set(cargados.filter((c) => c.lotes.length > 0).map((c) => c.itemCode))
  return pedidos.filter((p) => !con.has(p.itemCode))
}

/**
 * v3.02: ¿se puede tocar "Entregado"? (Lorenzo, 29/12/2026: el lote es obligatorio.)
 *   'faltan'   -> no se entrega hasta guardar todos los lotes.
 *   'sin_leer' -> SAP todavía no informó qué componentes llevan lote (tarda ~2 min).
 *                 Se avisa y se confirma: si la conexión con SAP está caída, un
 *                 freno duro acá pararía la planta. El lote se pide apenas llega.
 */
export function controlEntrega(faltan: ComponentePedido[], sinLeer: boolean): 'ok' | 'faltan' | 'sin_leer' {
  if (faltan.length) return 'faltan'
  return sinLeer ? 'sin_leer' : 'ok'
}

/** Ya está (o puede estar) en SAP: el lote no se cambia más. Misma regla que la base. */
export const loteCerrado = (c?: LotesConsumo) => !!c?.sapEstado && ['ok', 'enviando', 'incierto', 'descartado'].includes(c.sapEstado)

/**
 * v3.06 — LOTE AUTOMÁTICO DE ARRANQUE (Lorenzo, 29/12/2026): el primer mes todos los
 * insumos y artículos comprados llevan el lote 001. Se carga y se guarda solo; se puede
 * cambiar. Los SEMIELABORADOS no: su lote lo eligen a mano en Logística.
 * PARA APAGARLO, cuando se usen lotes reales por recepción: LOTE_AUTOMATICO = ''.
 */
export const LOTE_AUTOMATICO: string = '001'
export const CARGA_AUTOMATICA = 'Automático'

export function loteAutomatico(c: Pick<ComponenteConLote, 'itemCode' | 'semi'>): string {
  // El catálogo cubre un semielaborado cuya receta todavía no llegó de SAP.
  return c.semi || componentePorCodigo(c.itemCode) ? '' : LOTE_AUTOMATICO
}

/**
 * Los que se completan solos: insumos SIN registro. Si alguien ya cargó algo (aunque
 * después lo haya borrado), no se toca. Una tarea finalizada tampoco: lo pendiente de
 * antes se resuelve mirándolo, no se emite solo.
 */
export function lotesAutomaticos(tarea: Pick<Tarea, 'id' | 'estado'>, pedidos: ComponentePedido[], conRegistro: Iterable<string>, ahoraISO: string): LotesConsumo[] {
  if (tarea.estado === 'finalizada') return []
  const ya = new Set(conRegistro)
  return pedidos.filter((p) => !ya.has(p.itemCode) && p.necesita > 0 && loteAutomatico(p)).map((p) => ({
    id: idLotesConsumo(tarea.id, p.itemCode), tareaId: tarea.id, itemCode: p.itemCode,
    lotes: [{ lote: loteAutomatico(p), cantidad: p.necesita }], cargadoPor: CARGA_AUTOMATICA, actualizado: ahoraISO,
  }))
}

export interface FilaLote { lote: string; cantidad: string }

/** "23,5" o "23.5" */
const numero = (t: string) => Number(t.trim().replace(',', '.'))

/**
 * Valida lo tipeado para un componente. Filas vacías se ignoran; sin ninguna fila
 * completa devuelve lista vacía (= sin cargar). Con un solo lote y la cantidad en
 * blanco vale lo que pide la receta.
 */
export function leerFilas(filas: FilaLote[], necesita: number): { ok: true; lotes: LoteUsado[] } | { ok: false; error: string } {
  const usadas = filas.filter((f) => f.lote.trim())
  if (filas.some((f) => !f.lote.trim() && f.cantidad.trim() && filas.length > 1)) return { ok: false, error: 'Hay una cantidad sin número de lote.' }
  const out: LoteUsado[] = []
  for (const f of usadas) {
    const v = validarLote(f.lote)
    if (!v.ok) return { ok: false, error: `El lote no puede superar los ${MAX_LOTE} caracteres.` }
    const cantidad = usadas.length === 1 && !f.cantidad.trim() ? necesita : numero(f.cantidad)
    if (!f.cantidad.trim() && usadas.length > 1) return { ok: false, error: `Falta la cantidad del lote ${v.lote}.` }
    if (!Number.isFinite(cantidad) || cantidad <= 0) return { ok: false, error: `La cantidad del lote ${v.lote} no es válida.` }
    if (out.some((x) => x.lote === v.lote)) return { ok: false, error: `El lote ${v.lote} está repetido.` }
    out.push({ lote: v.lote, cantidad: red(cantidad) })
  }
  return { ok: true, lotes: out }
}

export const totalLotes = (lotes: LoteUsado[]) => red(lotes.reduce((s, l) => s + l.cantidad, 0))
