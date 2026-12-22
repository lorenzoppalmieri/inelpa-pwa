import { describe, expect, it } from 'vitest'
import {
  aprobarTarjeta, completarAT, estadoBobina, faltantesRenglon, materialCorto, nuevaTarjetaBT,
  pendientesDeAT, pideTarjeta, renglon, tarjetasDeTarea,
} from '../bobinas'
import { controlCalidadFromRow, controlCalidadToRow, porValidar } from '../controles'

// v2.84 — Identificación de bobina: BT -> AT -> encargado, sobre la misma tarjeta.

const tBT = { id: 'bt1', sectorId: 'bob_dist_bt' as const, modelo: 'TTS 5000/33/138', nroTransformador: undefined }
const r = { operarios: 'Jalil / Rodriguez', codigo: 'M15-001', version: '1', fase: '2', obs: '2 soldaduras' }

describe('qué tareas piden tarjeta', () => {
  const base = { estado: 'finalizada' as const, finReal: '2026-12-22T15:00:00.000Z' }
  it('BT y AT terminadas desde el arranque', () => {
    expect(pideTarjeta({ ...base, sectorId: 'bob_rural_bt' })).toBe('bt')
    expect(pideTarjeta({ ...base, sectorId: 'bob_dist_at' })).toBe('at')
  })
  it('no: en curso, reparaciones, otros sectores o anteriores', () => {
    expect(pideTarjeta({ ...base, estado: 'en_proceso', sectorId: 'bob_dist_bt' })).toBeNull()
    expect(pideTarjeta({ ...base, tipo: 'reparacion', sectorId: 'bob_dist_bt' })).toBeNull()
    expect(pideTarjeta({ ...base, sectorId: 'montaje_pa_dist' })).toBeNull()
    expect(pideTarjeta({ ...base, finReal: '2026-12-10T15:00:00.000Z', sectorId: 'bob_dist_bt' })).toBeNull()
  })
})

describe('las tres etapas', () => {
  const bt = nuevaTarjetaBT({ tarea: tBT, material: 'Al', r, firmaPor: 'jalil.x', firmaNombre: 'Jalil X', ahora: new Date('2026-12-22T15:10:00Z') })

  it('BT crea la tarjeta y queda Pendiente de AT', () => {
    expect(estadoBobina(bt)).toBe('pendiente_at')
    expect(renglon(bt, 'bt')).toMatchObject({ operarios: 'Jalil / Rodriguez', codigo: 'M15-001', fase: '2', firmaPor: 'jalil.x' })
    expect(renglon(bt, 'at')).toBeNull()
    expect(bt.datos.material).toBe('Al')
    // No aparece en "Por validar" de las planillas de herrería.
    expect(porValidar(bt)).toBe(false)
  })

  it('AT la elige de la lista y la completa: Pendiente de control', () => {
    const otra = nuevaTarjetaBT({ tarea: { ...tBT, id: 'bt2', modelo: 'TMR 10/13' }, r, firmaPor: 'a', firmaNombre: 'A' })
    expect(pendientesDeAT([otra, bt], 'TTS 5000/33/138')[0].id).toBe(bt.id)
    const at = completarAT(bt, { tareaId: 'at1', r: { ...r, operarios: 'Pérez', obs: undefined }, relacion: { f1: '4,35' }, firmaPor: 'perez.j', firmaNombre: 'Pérez J' })
    expect(estadoBobina(at)).toBe('pendiente_control')
    expect(at.id).toBe(bt.id) // misma tarjeta, no se duplica
    expect(renglon(at, 'bt')?.operarios).toBe('Jalil / Rodriguez') // BT intacto
    expect(renglon(at, 'at')?.operarios).toBe('Pérez')
    expect(at.datos.rel_1).toBe('4,35')
    expect(pendientesDeAT([at], 'x')).toHaveLength(0)

    const ok = aprobarTarjeta(at, { medidaExt: '520', relacion: { f2: '4,36' }, obs: 'ok', usuario: 'kaiser.ulises' })
    expect(estadoBobina(ok)).toBe('aprobada')
    expect(ok.datos.medida_ext).toBe('520')
    expect(ok.datos.rel_1).toBe('4,35')
    expect(ok.datos.rel_2).toBe('4,36')
    expect(ok.validadoPor).toBe('kaiser.ulises')
  })

  it('cuántas cargó cada tarea', () => {
    const at = completarAT(bt, { tareaId: 'at1', r, firmaPor: 'p', firmaNombre: 'P' })
    expect(tarjetasDeTarea([at], { id: 'bt1', sectorId: 'bob_dist_bt' })).toHaveLength(1)
    expect(tarjetasDeTarea([at], { id: 'at1', sectorId: 'bob_dist_at' })).toHaveLength(1)
    expect(tarjetasDeTarea([at], { id: 'at9', sectorId: 'bob_dist_at' })).toHaveLength(0)
  })

  it('ida y vuelta a la base sin perder nada', () => {
    expect(controlCalidadFromRow(controlCalidadToRow(bt))).toEqual(bt)
  })
})

describe('validaciones', () => {
  it('renglón completo para firmar', () => {
    expect(faltantesRenglon({ operarios: '', codigo: '', version: '', fase: '' })).toEqual(['Operario', 'Código', 'Versión', 'N° de fase'])
    expect(faltantesRenglon(r)).toEqual([])
    expect(faltantesRenglon({ ...r, fase: '4' })).toEqual(['N° de fase'])
  })
  it('material de la planilla', () => {
    expect(materialCorto('aluminio')).toBe('Al')
    expect(materialCorto('cobre')).toBe('Cu')
    expect(materialCorto(undefined)).toBeUndefined()
  })
})
