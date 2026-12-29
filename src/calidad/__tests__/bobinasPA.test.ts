import { describe, expect, it } from 'vitest'
import { camposBobinas } from '../bobinasPA'
import { FORMULARIOS_CALIDAD } from '../formularios'

const at = (n: number, lote: string) => ({ itemCode: `BOBALT000024${3 + n}`, nombre: `Bobina AT Distribucion Trifasica Redondo 100/13 F${n} Al`, lote })
const bt = (n: number, lote: string) => ({ itemCode: `BOBBAJ000024${3 + n}`, nombre: `Bobina BT Distribucion Trifasica Redondo 100/13 F${n} Al`, lote })

describe('v3.05 lotes de bobinas en la planilla de Parte Activa', () => {
  it('OF 1158: cada lote en su fase, y las claves existen en la planilla', () => {
    const r = camposBobinas([at(1, 'm3 5555 m15'), at(2, 'm3 666 m15'), at(3, 'm3 1111 m15'), bt(1, '1111'), bt(2, 'm3.555'), bt(3, 'm3 6666'),
      { itemCode: 'NUCSTE0000043', nombre: 'Nucleo Trifasico', lote: '001' }, { itemCode: 'PREINF0000116', nombre: 'Prensayugo', lote: '001' }])
    expect(r).toEqual({
      bobina_f1: 'm3 5555 m15', bobina_f2: 'm3 666 m15', bobina_f3: 'm3 1111 m15',
      bobina_bt_f1: '1111', bobina_bt_f2: 'm3.555', bobina_bt_f3: 'm3 6666', nucleo: '001',
    })
    const claves = FORMULARIOS_CALIDAD.pa_dist.campos.map((c) => c.key)
    for (const k of Object.keys(r)) expect(claves).toContain(k)
  })
  it('rural sin fase: F1; varias unidades: todos los lotes sin repetir', () => {
    const f = (lote: string) => ({ itemCode: 'BOBALT0000029', nombre: 'Bobina AT Rural Bifasica 75/13 Cu', lote })
    expect(camposBobinas([f('A'), f('B'), f('A'), f(' ')])).toEqual({ bobina_f1: 'A / B' })
  })
})
