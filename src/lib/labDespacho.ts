import type { DespachoTrafo, ModeloTransformador, TareaLaboratorio } from '../types'
import { buscarDespachoEnPlantaPorSerie, despachosEntregadosConSerie, idDespachoDeLab } from '../types'
import { datosModelo, buscarModelo } from './modeloTrafo'
import { fechaCorta } from './time'

// v2.79 — Despacho que genera un trafo APROBADO en Laboratorio. Función pura
// (sin base) para poder testearla; la usa lib/resultadoLab.ts.

/**
 * Arma el despacho de un trafo aprobado (función pura, se testea sola).
 * `aviso` es lo que hay que mostrarle al laboratorista si la serie ya existe.
 */
export function despachoDeAprobacion(
  t: TareaLaboratorio,
  serie: string,
  catalogo: ModeloTransformador[],
  todosDespachos: DespachoTrafo[],
  ahoraISO: string,
  usuario?: string,
): { despacho: DespachoTrafo; aviso?: string } {
  const dm = datosModelo(t.modelo, buscarModelo(t.modelo, catalogo))
  const enPlanta = buscarDespachoEnPlantaPorSerie(todosDespachos, serie)
  const previo = despachosEntregadosConSerie(todosDespachos, serie)[0]
  const nota = enPlanta
    ? `⚠ SERIE DUPLICADA: la serie ${serie} ya figura en otra ficha (${enPlanta.estado}${enPlanta.deposito ? ` · ${enPlanta.deposito}` : ''}). Logística tiene que resolver cuál queda.`
    : previo
      ? `⟳ 2ª vuelta: la serie ${serie} ya se entregó${previo.entregadaEn ? ` el ${fechaCorta(previo.entregadaEn)}` : ''}${previo.cliente ? ` a ${previo.cliente}` : ''}.`
      : undefined
  const aviso = enPlanta
    ? `La serie ${serie} YA EXISTE en Despacho (${enPlanta.estado}${enPlanta.deposito ? ` en ${enPlanta.deposito}` : ''} · cliente ${enPlanta.cliente || 'Stock'} · OT ${enPlanta.ot || '—'}).\n\n`
      + 'El transformador se liberó igual, pero dos unidades no pueden compartir serie: quedó marcado como conflicto en Logística.'
    : previo
      ? `La serie ${serie} ya se había entregado${previo.entregadaEn ? ` el ${fechaCorta(previo.entregadaEn)}` : ''}.\n\n`
        + 'Se creó un despacho NUEVO (segunda vuelta del equipo). Queda anotado en las observaciones.'
      : undefined
  const despacho: DespachoTrafo = {
    id: idDespachoDeLab(t.id),
    laboratorioId: t.id,
    ot: t.ot ?? '',
    cliente: t.cliente || 'Stock',
    nroSerie: serie,
    numerosSerie: [serie],
    modelo: dm.nombre || undefined,
    tipo: dm.tipo,
    potencia: dm.potencia,
    linea: t.linea ?? 'distribucion',
    fechaIngreso: ahoraISO,
    estado: 'esperando_embalaje',
    observaciones: nota,
    // Fichas viejas que ya tenían un PDF subido: no se pierde.
    protocoloPath: t.protocoloPath,
    protocoloNombre: t.protocoloNombre,
    creada: ahoraISO,
    creadaPor: usuario,
  }
  return { despacho, aviso }
}
