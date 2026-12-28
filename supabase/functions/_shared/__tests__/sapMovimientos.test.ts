import { describe, expect, it } from 'vitest'
import { MAX_TRAZA, crearHandlerMovimientos, limpiarTraza } from '../sapMovimientos'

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
      id: ID, resultado: 'ok', sapDocEntry: 116, sapDocNum: 27, emisiones: null, errorCodigo: null, errorMensaje: null, traza: null,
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

describe('v2.83: traza de cada llamada al Service Layer', () => {
  it('pasa payload y respuesta, y descarta el /Login (lleva la clave)', async () => {
    const { h, llamadas } = armar()
    const traza = [
      { metodo: 'POST', ruta: '/Login', payload: { UserName: 'pwa', Password: 'secreta' }, status: 200 },
      { metodo: 'GET', ruta: '/ProductionOrders(612)', status: 200, respuesta: { AbsoluteEntry: 612 }, ms: 120 },
      { metodo: 'POST', ruta: '/InventoryGenEntries', payload: { DocumentLines: [{ BaseType: 202, BaseEntry: 612 }] }, status: 201, respuesta: { DocEntry: 55, DocNum: 9 } },
    ]
    await h(post({ accion: 'resultado', id: ID, resultado: 'ok', traza }))
    const t = (llamadas.resultado[0] as { traza: Array<Record<string, unknown>> }).traza
    expect(t.map((x) => x.ruta)).toEqual(['/ProductionOrders(612)', '/InventoryGenEntries'])
    expect(JSON.stringify(t)).not.toContain('secreta')
    expect(t[1]).toMatchObject({ metodo: 'POST', status: 201, respuesta: { DocEntry: 55, DocNum: 9 } })
  })

  it('recorta lo enorme, tope de llamadas, e ignora basura sin fallar', () => {
    const grande = { value: 'x'.repeat(50000) }
    const t = limpiarTraza([{ metodo: 'GET', ruta: '/ProductionOrders(1)', respuesta: grande }, 'basura', null, { sinRuta: 1 }])!
    expect(t).toHaveLength(1)
    expect(t[0].respuesta).toHaveProperty('recortado')
    expect(limpiarTraza(Array.from({ length: 100 }, () => ({ metodo: 'GET', ruta: '/x' })))).toHaveLength(MAX_TRAZA)
    expect(limpiarTraza('no es lista')).toBeNull()
  })
})

describe('v2.93: componentes manuales con lote de cada OF', () => {
  it('entrega las OF a leer y guarda solo líneas válidas', async () => {
    const guardado: unknown[] = []
    const h = crearHandlerMovimientos({
      tokenEsperado: TOKEN, tomar: async () => [], resultado: async () => ({ ok: true }),
      ofsALeer: async () => [{ docEntry: 1684 }],
      guardarComponentes: async (d, l) => { guardado.push([d, l]); return { ok: true } },
    })
    expect(await (await h(post({ accion: 'ofs_a_leer' }))).json()).toEqual({ ok: true, ofs: [{ docEntry: 1684 }] })
    const linea = { linea: 1, itemCode: 'PLACOB0000013', nombre: 'Planchuela', porUnidad: 11.5, uom: 'Kg', almacen: 'ALM03' }
    expect((await h(post({ accion: 'of_componentes', docEntry: 1684, lineas: [{ ...linea, otro: 1 }, { itemCode: 'X' }, null] }))).status).toBe(200)
    expect(guardado).toEqual([[1684, [linea]]])
    expect((await h(post({ accion: 'of_componentes', docEntry: 'x', lineas: [] }))).status).toBe(400)
  })
})

it('v2.95: un worker viejo (sin emisiones: true) no recibe emisiones', async () => {
  const pedidos: boolean[] = []
  const h = crearHandlerMovimientos({ tokenEsperado: TOKEN, tomar: async (_l, _w, e) => { pedidos.push(e); return [] }, resultado: async () => ({ ok: true }) })
  await h(post({ accion: 'tomar' })); await h(post({ accion: 'tomar', emisiones: true }))
  expect(pedidos).toEqual([false, true])
})
