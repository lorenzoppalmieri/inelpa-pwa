import { describe, expect, it } from 'vitest'
import { FORMULARIOS_CALIDAD, itemsDe } from '../formularios'
import {
  controlCalidadFromRow, controlCalidadToRow, faltantes, formularioParaTarea, idControlFinal, idControlTarea,
  numero, porValidar, resumenControl, respuestasFinales, textoDefecto, type ControlCalidad, type RespuestaCalidad,
} from '../controles'

// v2.80 — Controles de calidad (planillas RIT 8.5.1 en digital).

const todoOk = (id: keyof typeof FORMULARIOS_CALIDAD): Record<string, RespuestaCalidad> =>
  Object.fromEntries(itemsDe(FORMULARIOS_CALIDAD[id]).filter((i) => !i.medicion).map((i) => [i.cod, { r: 'ok' as const }]))

describe('las planillas', () => {
  it('cantidad de puntos igual al papel', () => {
    const n = (id: keyof typeof FORMULARIOS_CALIDAD) => itemsDe(FORMULARIOS_CALIDAD[id]).length
    expect(n('herr_tapa_tanque')).toBe(21)
    expect(n('herr_cuba')).toBe(26)
    expect(n('lavado_pintura')).toBe(10)
    expect(n('pa_dist')).toBe(30)
    expect(n('enc_dist')).toBe(12)
    expect(n('final_dist')).toBe(29)
    expect(n('pa_rural')).toBe(28)
    expect(n('enc_rural')).toBe(14)
    expect(n('final_rural')).toBe(26)
  })

  it('ningún punto repetido dentro de una planilla', () => {
    for (const f of Object.values(FORMULARIOS_CALIDAD)) {
      const cods = itemsDe(f).map((i) => i.cod)
      expect(new Set(cods).size, f.id).toBe(cods.length)
    }
  })
})

describe('qué planilla le toca a cada tarea', () => {
  it('por sector y pieza', () => {
    expect(formularioParaTarea({ sectorId: 'soldadura_dist' }, 'herreria_cuba')).toBe('herr_cuba')
    expect(formularioParaTarea({ sectorId: 'soldadura_dist' }, 'herreria_tapa')).toBe('herr_tapa_tanque')
    expect(formularioParaTarea({ sectorId: 'soldadura_dist' }, 'herreria_tanque')).toBe('herr_tapa_tanque')
    expect(formularioParaTarea({ sectorId: 'soldadura_dist' })).toBe('elegir_herreria')
    expect(formularioParaTarea({ sectorId: 'lavado_pintura' })).toBe('lavado_pintura')
    expect(formularioParaTarea({ sectorId: 'montaje_pa_dist' })).toBe('pa_dist')
    expect(formularioParaTarea({ sectorId: 'montaje_po_rural' })).toBe('enc_rural')
  })
  it('sin planilla: otros sectores y reparaciones', () => {
    expect(formularioParaTarea({ sectorId: 'bob_dist_at' })).toBeNull()
    expect(formularioParaTarea({ sectorId: 'soldadura_rural' })).toBeNull()
    expect(formularioParaTarea({ sectorId: 'montaje_pa_dist', tipo: 'reparacion' })).toBeNull()
  })
  it('ids determinísticos: volver a finalizar reescribe el mismo control', () => {
    expect(idControlTarea('t1')).toBe('cc_t1')
    expect(idControlFinal('montaje', 'lab1')).not.toBe(idControlFinal('pt', 'lab1'))
  })
})

describe('completar y evaluar', () => {
  const enc = FORMULARIOS_CALIDAD.enc_dist
  const pa = FORMULARIOS_CALIDAD.pa_dist

  it('no se guarda a medias', () => {
    expect(faltantes(enc, {}, {})).toHaveLength(12)
    expect(faltantes(enc, todoOk('enc_dist'), {})).toEqual([])
  })

  it('los campos obligatorios del encabezado se piden', () => {
    const f = faltantes(pa, todoOk('pa_dist'), {})
    expect(f).toContain('Código de bobina F1')
    expect(f).toContain('Código del núcleo')
    expect(faltantes(pa, todoOk('pa_dist'), { bobina_f1: 'B1', nucleo: 'N9' })).toEqual([])
  })

  it('un No necesita observación', () => {
    const r = { ...todoOk('enc_dist'), '4.2.3': { r: 'no' as const } }
    expect(faltantes(enc, r, {})).toEqual(['4.2.3 (observación del No)'])
    const r2 = { ...todoOk('enc_dist'), '4.2.3': { r: 'no' as const, obs: 'conmutador girado' } }
    expect(faltantes(enc, r2, {})).toEqual([])
    const res = resumenControl(enc, r2, {})
    expect(res.resultado).toBe('con_no')
    expect(textoDefecto(enc, res.noItems)).toMatch(/R\.I\.T\. 8\.5\.1\/23.*4\.2\.3 Posición del conmutador — conmutador girado/)
  })

  it('No aplica solo donde la planilla lo permite y no cuenta como No', () => {
    const tapa = FORMULARIOS_CALIDAD.herr_tapa_tanque
    const r = { ...todoOk('herr_tapa_tanque'), '4.1.9 a': { r: 'na' as const } }
    expect(resumenControl(tapa, r, {}).resultado).toBe('ok')
    expect(itemsDe(tapa).filter((i) => i.admiteNA).map((i) => i.cod)).toEqual(['4.1.8 a', '4.1.8 b', '4.1.9 a', '4.1.9 b', '4.1.9 c', '4.1.9 d'])
  })

  it('espesores de pintura: el OK/No sale de la tolerancia', () => {
    const lp = FORMULARIOS_CALIDAD.lavado_pintura
    const base = todoOk('lavado_pintura')
    expect(faltantes(lp, base, { instrumento: 'M-01' })).toEqual(['4.4.3 (valor medido)', '4.4.4 (valor medido)'])
    const ok = resumenControl(lp, base, { instrumento: 'M-01', esp_int: '45', esp_ext: '100' })
    expect(ok.resultado).toBe('ok')
    const mal = resumenControl(lp, base, { instrumento: 'M-01', esp_int: '51', esp_ext: '110' })
    expect(mal.resultado).toBe('con_no')
    expect(mal.noItems.map((n) => n.cod)).toEqual(['4.4.3'])
    expect(mal.noItems[0].obs).toMatch(/medido 51/)
    // Los bordes de la tolerancia son OK; coma decimal también.
    expect(resumenControl(lp, base, { instrumento: 'x', esp_int: '30', esp_ext: '120' }).resultado).toBe('ok')
    expect(numero('38,5')).toBe(38.5)
    // Al guardar, el resultado de la medición queda en las respuestas.
    expect(respuestasFinales(lp, base, { esp_int: '51', esp_ext: '110' })['4.4.3']).toEqual({ r: 'no' })
  })
})

describe('firma del encargado y fila de la base', () => {
  const c: ControlCalidad = {
    id: 'cc_t1', formulario: 'herr_cuba', rit: 'R.I.T. 8.5.1/28', version: '04', tareaId: 't1', sectorId: 'soldadura_dist',
    respuestas: { '4.2.1': { r: 'ok' } }, datos: { origen: 'propio' }, resultado: 'ok', itemsNo: 0,
    completadoPor: 'perez.juan', completadoEn: '2026-12-15T12:00:00.000Z', actualizado: '2026-12-15T12:00:00.000Z',
  }
  it('Herrería queda por validar hasta que firma el encargado; Montaje no lo necesita', () => {
    expect(porValidar(c)).toBe(true)
    expect(porValidar({ ...c, validadoEn: '2026-12-15T13:00:00.000Z' })).toBe(false)
    expect(porValidar({ ...c, formulario: 'pa_dist' })).toBe(false)
  })
  it('ida y vuelta a la fila de Supabase sin perder nada', () => {
    expect(controlCalidadFromRow(controlCalidadToRow(c))).toEqual(c)
  })
})
