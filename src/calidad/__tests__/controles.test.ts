import { describe, expect, it } from 'vitest'
import { FORMULARIOS_CALIDAD, itemsDe } from '../formularios'
import {
  aplicarDecisiones, controlCalidadFromRow, controlCalidadToRow, faltantes, formularioParaTarea, idControlFinal, idControlTarea,
  numero, porValidar, enRetrabajo, esDefectoDePlanilla, resumenControl, respuestasFinales, textoDefecto, type ControlCalidad, type RespuestaCalidad,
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
    expect(f).toContain('Bobina AT F1 (lote)')
    expect(f).toContain('Núcleo (lote)')
    expect(faltantes(pa, todoOk('pa_dist'), { bobina_f1: 'B1', nucleo: 'N9' })).toEqual([])
  })

  it('v2.86: PA pide la BT y la relación debajo de cada bobina, sin bloquear', () => {
    for (const f of [FORMULARIOS_CALIDAD.pa_dist, FORMULARIOS_CALIDAD.pa_rural]) {
      expect(f.campos.filter((c) => c.debajoDe).map((c) => [c.key, c.debajoDe])).toEqual([
        ['bobina_bt_f1', 'bobina_f1'], ['bobina_bt_f2', 'bobina_f2'], ['bobina_bt_f3', 'bobina_f3'],
        ['relacion_f1', 'bobina_f1'], ['relacion_f2', 'bobina_f2'], ['relacion_f3', 'bobina_f3'],
      ])
      // Todo "debajoDe" apunta a un campo que existe: si no, no se dibujaría.
      for (const c of f.campos) if (c.debajoDe) expect(f.campos.some((x) => x.key === c.debajoDe && !x.debajoDe)).toBe(true)
    }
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

  it('v2.85: N/A vale en TODOS los puntos de TODAS las planillas y nunca es defecto', () => {
    for (const f of Object.values(FORMULARIOS_CALIDAD)) {
      const na = Object.fromEntries(itemsDe(f).map((i) => [i.cod, { r: 'na' as const }]))
      const datos = Object.fromEntries(f.campos.filter((c) => c.obligatorio && c.key !== 'instrumento').map((c) => [c.key, 'x']))
      expect(faltantes(f, na, datos), f.id).toEqual([])
      const res = resumenControl(f, na, datos)
      expect(res.resultado, f.id).toBe('ok')
      expect(res.noItems, f.id).toEqual([])
      expect(textoDefecto(f, res.noItems)).toBeUndefined()
      expect(respuestasFinales(f, na, datos)[itemsDe(f)[0].cod]).toEqual({ r: 'na' })
    }
  })

  it('v2.85: con N/A y No mezclados, el defecto lista solo los No', () => {
    const r = { ...todoOk('enc_dist'), '4.2.1': { r: 'na' as const }, '4.2.3': { r: 'no' as const, obs: 'girado' } }
    const res = resumenControl(enc, r, {})
    expect(res.noItems.map((n) => n.cod)).toEqual(['4.2.3'])
    expect(esDefectoDePlanilla(textoDefecto(enc, res.noItems))).toBe(true)
    expect(esDefectoDePlanilla('Capa irregular en AT')).toBe(false)
    expect(esDefectoDePlanilla(undefined)).toBe(false)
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
    // v2.91: las secciones las controla el operario; el encargado solo ve los No.
    expect(porValidar({ ...c, itemsNo: 0 })).toBe(false)
    expect(porValidar({ ...c, itemsNo: 1 })).toBe(true)
    expect(porValidar({ ...c, validadoEn: '2026-12-15T13:00:00.000Z' })).toBe(false)
    expect(porValidar({ ...c, formulario: 'pa_dist' })).toBe(false)
  })
  it('v2.85: Montaje espera al encargado solo si tiene algún No del circuito nuevo', () => {
    const m: ControlCalidad = { ...c, formulario: 'pa_rural', resultado: 'con_no', itemsNo: 2 }
    expect(porValidar(m)).toBe(false) // anterior: SGO ya se abrió solo
    const nuevo = { ...m, datos: { circuito_no: 'encargado' } }
    expect(porValidar(nuevo)).toBe(true)
    expect(porValidar({ ...nuevo, itemsNo: 0 })).toBe(false)
    expect(porValidar({ ...nuevo, validadoEn: '2026-12-23T10:00:00.000Z' })).toBe(false)
  })
  it('v2.85: si la planilla se rehace después de un retrabajo, vuelve a quedar pendiente', () => {
    expect(enRetrabajo({ ...c, retrabajoEn: '2026-12-15T13:00:00+00:00' })).toBe(true)
    expect(enRetrabajo({ ...c, retrabajoEn: '2026-12-15T11:00:00+00:00' })).toBe(false)
  })
  it('v2.85: la decisión del encargado queda por punto, solo en los No', () => {
    const r = { a: { r: 'no' as const, obs: 'poros' }, b: { r: 'no' as const, obs: 'no lleva' }, c: { r: 'na' as const }, d: { r: 'ok' as const } }
    const out = aplicarDecisiones(r, { a: { dec: 'retrabajo' }, b: { dec: 'observacion', decObs: ' no aplica ' }, c: { dec: 'retrabajo' }, d: { dec: 'retrabajo' } })
    expect(out).toEqual({
      a: { r: 'no', obs: 'poros', dec: 'retrabajo' }, b: { r: 'no', obs: 'no lleva', dec: 'observacion', decObs: 'no aplica' },
      c: { r: 'na' }, d: { r: 'ok' },
    })
    const fila = { ...c, respuestas: out }
    expect(controlCalidadFromRow(controlCalidadToRow(fila))).toEqual(fila)
  })
  it('ida y vuelta a la fila de Supabase sin perder nada', () => {
    expect(controlCalidadFromRow(controlCalidadToRow(c))).toEqual(c)
  })
})
