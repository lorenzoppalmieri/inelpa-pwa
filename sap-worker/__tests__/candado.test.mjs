import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { VENCE_MS, tomarCandado } from '../candado.mjs'

const ruta = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cand-')), 'worker.lock')

describe('candado del worker', () => {
  it('con otro worker vivo, no arranca', () => {
    const r = ruta()
    const a = tomarCandado(r, { pid: 1 })
    expect(tomarCandado(r, { pid: 2 })).toEqual({ ok: false, pid: 1 })
    a.soltar()
    expect(fs.existsSync(r)).toBe(false)
  })
  it('un candado viejo se ignora aunque su número de proceso exista hoy (caso 22/12)', () => {
    const r = ruta()
    fs.writeFileSync(r, String(process.pid)) // número vivo, pero de otro programa
    const viejo = new Date(Date.now() - VENCE_MS - 1000)
    fs.utimesSync(r, viejo, viejo)
    const b = tomarCandado(r, { pid: 999999 })
    expect(b.ok).toBe(true)
    b.soltar()
  })
  it('el worker desplazado se da cuenta y no borra el candado del nuevo', () => {
    const r = ruta()
    const a = tomarCandado(r, { pid: 1 })
    const b = tomarCandado(r, { pid: 2, ahora: () => Date.now() + VENCE_MS + 1000 })
    expect(a.esMio()).toBe(false)
    a.soltar()
    expect(b.esMio()).toBe(true)
    b.soltar()
  })
})
