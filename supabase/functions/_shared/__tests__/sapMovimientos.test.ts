import { describe, expect, it } from 'vitest'
import { crearHandlerMovimientos } from '../sapMovimientos'

// ============================================================
// v2.73 — Puente worker <-> Supabase de la cola de movimientos a SAP.
// ============================================================
const TOKEN = 'w'.repeat(48)
const ID = '3f1c2a5e-8b7d-4c1a-9e2f-0a1b2c3d4e5f'

function armar() {
  const llamadas: { tomar: unknown[]; resultado: unknown[] } = { tomar: [], resultado: [] }
  const h = crearHandlerMovimientos({
    tokenEsperado: TOKEN,
    tomar: async (limite, worker) => { llamadas.tomar.push({ limite, worker }); return [{ id: ID }] },
    resultado: async (p) => { llamadas.resultado.push(p); return { ok: true } },
  })
  return { h, llamadas }
}
const post = (body: unknown, token = TOKEN) => new Request('https://x/sap-movimientos', {
  method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

describe('sap-movimientos', () => {
  it('sin el token del worker: 401 y no toca la base', async () => {
    const { h, llamadas } = armar()
    expect((await h(post({ accion: 'tomar' }, 'otro'.repeat(12)))).status).toBe(401)
    expect(llamadas.tomar).toHaveLength(0)
  })

  it('tomar: limita el lote a 50 y devuelve los movimientos', async () => {
    const { h, llamadas } = armar()
    const r = await h(post({ accion: 'tomar', limite: 500, worker: 'PC-PANOL' }))
    expect(r.status).toBe(200)
    expect(await r.json()).toEqual({ ok: true, movimientos: [{ id: ID }] })
    expect(llamadas.tomar).toEqual([{ limite: 50, worker: 'PC-PANOL' }])
  })

  it('resultado: pasa a la base solo campos conocidos', async () => {
    const { h, llamadas } = armar()
    const r = await h(post({ accion: 'resultado', id: ID, resultado: 'ok', sapDocEntry: 116, sapDocNum: 27, otro: 'x' }))
    expect(r.status).toBe(200)
    expect(llamadas.resultado[0]).toEqual({
      id: ID, resultado: 'ok', sapDocEntry: 116, sapDocNum: 27, emisiones: null, errorCodigo: null, errorMensaje: null,
    })
  })

  it('rechaza id que no es UUID, resultado desconocido y acción desconocida', async () => {
    const { h } = armar()
    expect((await h(post({ accion: 'resultado', id: '1', resultado: 'ok' }))).status).toBe(400)
    expect((await h(post({ accion: 'resultado', id: ID, resultado: 'borrar' }))).status).toBe(400)
    expect((await h(post({ accion: 'otra' }))).status).toBe(400)
  })

  it('si la base falla: 500 (el worker reintenta)', async () => {
    const h = crearHandlerMovimientos({
      tokenEsperado: TOKEN,
      tomar: async () => { throw new Error('caída') },
      resultado: async () => ({ ok: true }),
    })
    expect((await h(post({ accion: 'tomar' }))).status).toBe(500)
  })
})
