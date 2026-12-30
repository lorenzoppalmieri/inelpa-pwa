import { describe, expect, it } from 'vitest'
import { esResponsableLogistica, esSuperAdmin, PERMISOS } from '../roles'

describe('responsables de Logística', () => {
  it('Giuliano y Fiorela tienen los mismos permisos', () => {
    expect(esResponsableLogistica('giuliano_logistica')).toBe(true)
    expect(esResponsableLogistica('blua.fiorela')).toBe(true)
  })
  it('las cuentas de equipo y los demás, no', () => {
    for (const u of ['logistica_equipo', 'despacho', 'melany', 'kaiser.ulises', '', undefined]) expect(esResponsableLogistica(u)).toBe(false)
  })
  it('no le da acceso de gerencia ni a producción', () => {
    expect(esSuperAdmin({ usuario: 'blua.fiorela' })).toBe(false)
    expect(PERMISOS.logistica.gestionProduccion).toBe(false)
  })
})
