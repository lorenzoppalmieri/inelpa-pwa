import { describe, expect, it } from 'vitest'
import type { Tarea } from '../../types'
import { controlCalidadFromRow, controlCalidadToRow, porValidar, resumenControl, type RespuestaCalidad } from '../controles'
import { constructivoDe, FORMULARIOS_CALIDAD, itemsDe, noVaEn } from '../formularios'
import {
  armarParte, CARGA_VACIA, eventoDesdeRetrabajo, faltaParaCerrar, itemsRetrabajo, nuevoItemEncargado, type CargaEncargado,
} from '../circuitoRetrabajo'
import { esEventoRetrabajo, requisitosCierreRetrabajo } from '../../sgo/retrabajos'

// Lunes 28/12/2026, dentro del circuito nuevo.
const L = (h: number, m = 0) => new Date(`2026-12-28T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000-03:00`).toISOString()
const tarea = (o: Partial<Tarea> = {}): Tarea => ({
  id: 't1', tipo: 'fabricacion', sectorId: 'bob_dist_at', maquinaId: 'm1', operarioId: 'o1', modelo: 'TTD 315/13,2', semana: '2026-W53',
  prioridad: 1, estado: 'pausada', tiempoEstandarMin: 120, inicioReal: L(8), paradas: [], ...o,
} as Tarea)
const parada = (o = {}) => ({ id: 'p1', tareaId: 't1', causa: 'retrabajo' as const, inicio: L(9), observacion: 'espira cruzada', ...o })
const carga: CargaEncargado = { clasificacion: 'metodo', causa: 'tensión mal regulada', areaOrigen: 'bobinado_distribucion', solucion: 'rehizo la capa', minutos: '' }
const nombres = { operario: 'Gómez Juan', maquina: 'Bobinadora 7', sector: 'Bobinado AT' }

describe('operario detecta -> encargado -> SGO', () => {
  it('la parada le aparece al encargado mientras la resuelven, y no se puede cerrar todavía', () => {
    const [i] = itemsRetrabajo([tarea({ paradas: [parada()] })], [], L(9, 30))
    expect(i).toMatchObject({ estado: 'resolviendo', comentario: 'espira cruzada', minutosMedidos: 30, operarioId: 'o1', maquinaId: 'm1' })
    expect(faltaParaCerrar(i, carga)).toEqual(['que terminen de resolverlo'])
  })
  it('puede adelantar la causa; al terminar el operario queda lista con el tiempo de la tablet', () => {
    const [antes] = itemsRetrabajo([tarea({ paradas: [parada()] })], [], L(9, 30))
    const borrador = armarParte(antes, carga, nombres, 'kaiser.ulises', { estado: 'abierto' })
    expect(borrador.datos.minutos).toBeUndefined() // un tiempo que corre no es el final
    const [i] = itemsRetrabajo([tarea({ estado: 'en_proceso', paradas: [parada({ fin: L(9, 45) })] })], [borrador], L(12))
    expect(i).toMatchObject({ estado: 'falta_cerrar', minutosMedidos: 45 })
    expect(faltaParaCerrar(i, i.carga)).toEqual([])
  })
  it('a SGO llega completo: causa, comentario, tiempo, máquina y operario', () => {
    const [i] = itemsRetrabajo([tarea({ estado: 'en_proceso', paradas: [parada({ fin: L(9, 45) })] })], [], L(12))
    const e = eventoDesdeRetrabajo(i, carga, nombres, 'kaiser.ulises')
    expect(e).toMatchObject({
      estado: 'abierto', responsable: 'Lara', detectadoPor: 'kaiser.ulises', paradaId: 'p1', tareaId: 't1',
      causaRaiz: 'tensión mal regulada', contencion: 'rehizo la capa',
      retrabajo: { origen: 'parada_calidad', asignadoA: 'Lara', minutosRetrabajo: 45, operarioNombre: 'Gómez Juan', maquinaNombre: 'Bobinadora 7', observacionOrigen: 'espira cruzada', clasificacionCausa: 'metodo' },
    })
    expect(esEventoRetrabajo(e)).toBe(true)
    // A Lara le queda tomarlo, el resultado y el costo; la causa ya viene.
    const falta = requisitosCierreRetrabajo(e, []).join(' ')
    expect(falta).not.toMatch(/causa|corrección|disposición/i)
  })
  it('enviado o descartado: sale de la lista de abiertos y no se repite', () => {
    const ts = [tarea({ estado: 'en_proceso', paradas: [parada({ fin: L(9, 45) })] })]
    const [i] = itemsRetrabajo(ts, [])
    const env = armarParte(i, carga, nombres, 'u', { estado: 'enviado', eventoId: 'e1' })
    expect(itemsRetrabajo(ts, [env])).toMatchObject([{ estado: 'enviado' }])
    const desc = armarParte(i, CARGA_VACIA, nombres, 'u', { estado: 'descartado', motivo: 'se marcó sin querer' })
    expect(itemsRetrabajo(ts, [desc])).toMatchObject([{ estado: 'descartado' }])
    expect(controlCalidadFromRow(controlCalidadToRow(env)).datos).toEqual(env.datos)
    expect(porValidar(env)).toBe(false)
  })
  it('no toma otras paradas ni lo anterior al circuito nuevo', () => {
    const ts = [tarea({ paradas: [
      parada({ id: 'a', causa: 'espera_alambre' }), parada({ id: 'b', inicio: '2026-12-23T12:00:00.000Z', fin: '2026-12-23T13:00:00+00:00' }),
    ] })]
    expect(itemsRetrabajo(ts, [])).toEqual([])
  })
  it('montaje pide cómo lo solucionaron', () => {
    const [i] = itemsRetrabajo([tarea({ sectorId: 'montaje_pa_dist', estado: 'en_proceso', paradas: [parada({ causa: 'mon_retrabajo_bobina', fin: L(10) })] })], [])
    expect(faltaParaCerrar(i, { ...carga, solucion: '' })).toEqual(['cómo lo solucionaron'])
  })
  it('defecto al finalizar sin planilla: va al encargado; el de planilla, no', () => {
    const fin = { estado: 'finalizada' as const, finReal: L(11), calidadOk: false }
    expect(itemsRetrabajo([tarea({ ...fin, defecto: 'capa floja' })], [])).toMatchObject([{ origen: 'defecto', estado: 'falta_cerrar' }])
    expect(itemsRetrabajo([tarea({ ...fin, defecto: 'Control de calidad (R.I.T. 8.5.1/23): 4.1.5 x' })], [])).toEqual([])
  })
})

describe('lo detecta el encargado', () => {
  it('sin parada: pide el tiempo y no choca con otro retrabajo de la misma pieza', () => {
    const t = tarea({ estado: 'finalizada', finReal: L(10) })
    const [a, b] = [1, 2].map(() => nuevoItemEncargado({ sectorId: t.sectorId, tarea: t, maquinaId: 'm1', operarioId: 'o1', comentario: 'medida corta' }))
    expect(faltaParaCerrar(a, carga)).toEqual(['tiempo'])
    const con = { ...carga, minutos: '35' }
    const [ea, eb] = [a, b].map((i) => eventoDesdeRetrabajo(i, con, nombres, 'u'))
    expect(ea.retrabajo?.minutosRetrabajo).toBe(35)
    expect(ea.paradaId).toBeTruthy()
    expect(ea.paradaId).not.toBe(eb.paradaId)
  })
  it('mandado a corregir: espera a que terminen la tarea y toma su tiempo', () => {
    const rep = tarea({ id: 'rep', tipo: 'reparacion', estado: 'en_proceso', inicioReal: L(9) })
    const item = { ...nuevoItemEncargado({ sectorId: 'bob_dist_at', tarea: tarea(), comentario: 'x' }), origen: 'tarea' as const }
    const p = armarParte(item, item.carga, nombres, 'u', { estado: 'abierto' })
    const parte = { ...p, datos: { ...p.datos, tarea_rep: 'rep' } }
    expect(itemsRetrabajo([rep], [parte])).toMatchObject([{ estado: 'resolviendo' }])
    expect(itemsRetrabajo([{ ...rep, estado: 'finalizada', finReal: L(10) }], [parte])).toMatchObject([{ estado: 'falta_cerrar', minutosMedidos: 60 }])
  })
})

describe('Llenado Integral o con tanque', () => {
  it('se lee del catálogo; la pieza manda sobre el modelo', () => {
    expect(constructivoDe('Tapa Distribucion Llenado Integral 315/13 Al')).toBe('llenado_integral')
    expect(constructivoDe('Tapa Distribucion con Tanque Expansion 315/13 Al')).toBe('tanque')
    expect(constructivoDe(undefined, 'TTD 25/13 - Llenado Integral- Plataforma - Cobre')).toBe('llenado_integral')
    expect(constructivoDe('ARTICULO SAP', 'TMR 3/7 - Monoposte')).toBeUndefined()
  })
  it('los puntos que se marcan solos existen y son del grupo correcto', () => {
    const grupo = (c: string) => itemsDe(FORMULARIOS_CALIDAD.herr_tapa_tanque).find((i) => i.cod === c)?.grupo
    expect(noVaEn('herr_tapa_tanque', 'tanque').map(grupo)).toEqual(['Llenado Integral', 'Llenado Integral'])
    expect(new Set(noVaEn('herr_tapa_tanque', 'llenado_integral').map(grupo))).toEqual(new Set(['Con tanque']))
    const finales = itemsDe(FORMULARIOS_CALIDAD.final_dist).map((i) => i.cod)
    for (const c of noVaEn('final_dist', 'llenado_integral')) expect(finales).toContain(c)
  })
})

describe('N/A nunca es un defecto', () => {
  it('una planilla con N/A y sin No está OK y no le llega a nadie', () => {
    for (const f of Object.values(FORMULARIOS_CALIDAD)) {
      const r: Record<string, RespuestaCalidad> = Object.fromEntries(itemsDe(f).map((i) => [i.cod, { r: 'na' as const }]))
      expect(resumenControl(f, r, {}), f.id).toEqual({ resultado: 'ok', noItems: [] })
    }
  })
})
