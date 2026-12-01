import { describe, it, expect } from 'vitest'
import { RESPONSABLES_LOGISTICA } from '../../types'
import { idPersonalLogistica, rosterConSeleccion, rosterLogistica, type PersonalLogistica } from '../personal'

const p = (nombre: string, activo: boolean, orden: number): PersonalLogistica => ({
  id: idPersonalLogistica(nombre), origen: 'logistica', nombre, activo, orden,
  creadoEn: '2026-12-01T10:00:00Z', actualizadoEn: '2026-12-01T10:00:00Z',
})

describe('equipo de logística', () => {
  it('sin tabla usa la lista fija de respaldo', () => {
    const r = rosterLogistica([])
    expect(r.activos).toEqual(RESPONSABLES_LOGISTICA)
    expect(r.editable).toBe(false)
  })

  it('Nicolás entra, Juan sale de los selectores pero sigue en los reportes', () => {
    const r = rosterLogistica([p('Guillermo', true, 1), p('Juan', false, 3), p('Nicolás', true, 7), p('Lucas', true, 4)])
    expect(r.activos).toEqual(['Guillermo', 'Lucas', 'Nicolás'])
    expect(r.todos).toContain('Juan')
    expect(r.todos).toContain('Nicolás')
    // los de la lista fija que no se cargaron igual cuentan para la historia
    expect(r.todos).toContain('Orlando')
  })

  it('el id coincide con el del SQL (sin acentos, minúscula)', () => {
    expect(idPersonalLogistica('Nicolás')).toBe('logistica:nicolas')
    expect(idPersonalLogistica('  nicolas ')).toBe('logistica:nicolas')
    expect(idPersonalLogistica('Maximiliano')).toBe('logistica:maximiliano')
  })

  it('una tarea asignada a alguien de baja lo sigue mostrando, marcado', () => {
    const chips = rosterConSeleccion(['Guillermo', 'Nicolás'], ['Juan', 'Guillermo'])
    expect(chips).toEqual([
      { nombre: 'Guillermo', deBaja: false },
      { nombre: 'Nicolás', deBaja: false },
      { nombre: 'Juan', deBaja: true },
    ])
  })
})
