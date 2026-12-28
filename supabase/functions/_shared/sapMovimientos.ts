// ============================================================
// PUENTE WORKER <-> SUPABASE para los movimientos hacia SAP      (v2.73)
//
// El worker (sap-worker/, en una PC de INELPA con acceso a la red de SAP) no
// tiene la clave service_role: habla con esta Edge Function con su propio
// token (SAP_WORKER_TOKEN), y la función llama a las RPC que solo puede
// ejecutar el service_role.
//
//   POST { "accion": "tomar", "limite": 5, "worker": "PC-PAÑOL" }
//        -> 200 { ok: true, movimientos: [...] }
//   POST { "accion": "resultado", "id": "...", "resultado": "ok"|"reintentar"|"error"|"incierto",
//          "sapDocEntry": 116, "sapDocNum": 27, "emisiones": [...], "errorCodigo": "-5002",
//          "errorMensaje": "...", "traza": [{ metodo, ruta, payload, status, respuesta, ms }] }
//        -> 200 { ok: true }
//
// Puro (dependencias por parámetro), igual que sapHandler: se prueba sin Deno.
// ============================================================
import { tokenValido } from './sapHandler.ts'

export interface DepsMovimientos {
  tokenEsperado: string | undefined
  /** emisiones: el worker sabe procesar movimientos tipo 'emision' (v2.95). */
  tomar: (limite: number, worker: string | null, emisiones: boolean) => Promise<unknown>
  resultado: (p: Record<string, unknown>) => Promise<unknown>
  /** v2.93: OF que el worker tiene que leer de SAP (componentes manuales con lote). */
  ofsALeer?: (limite: number) => Promise<unknown>
  guardarComponentes?: (docEntry: number, lineas: Array<Record<string, unknown>>) => Promise<unknown>
  /** v2.96: códigos de receta sin descripción, y las que el worker leyó de SAP. */
  nombresFaltantes?: () => Promise<unknown>
  guardarNombres?: (nombres: Record<string, string>) => Promise<unknown>
  log?: (linea: string) => void
}

const RESULTADOS = ['ok', 'reintentar', 'error', 'incierto']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Máximo de llamadas por intento que se guardan (un recibo con emisiones son ~5). */
export const MAX_TRAZA = 30
/** Tope por payload / respuesta: una OF completa de SAP puede pesar decenas de KB. */
const MAX_JSON = 20000

/**
 * v2.83: deja pasar solo lo que sirve para auditar y nunca el /Login (lleva la
 * clave). Lo que no tiene forma de traza se descarta en silencio: la traza es
 * informativa y no puede hacer fallar el resultado del movimiento.
 */
export function limpiarTraza(x: unknown): Array<Record<string, unknown>> | null {
  if (!Array.isArray(x)) return null
  const recortar = (v: unknown) => {
    if (v === undefined) return null
    const txt = JSON.stringify(v)
    return txt && txt.length > MAX_JSON ? { recortado: txt.slice(0, MAX_JSON) } : v
  }
  const out: Array<Record<string, unknown>> = []
  for (const e of x) {
    if (out.length >= MAX_TRAZA) break
    if (e === null || typeof e !== 'object' || Array.isArray(e)) continue
    const r = e as Record<string, unknown>
    const ruta = typeof r.ruta === 'string' ? r.ruta.slice(0, 300) : ''
    if (!ruta || /^\/?log(in|out)/i.test(ruta)) continue
    out.push({
      metodo: typeof r.metodo === 'string' ? r.metodo.slice(0, 10) : '?',
      ruta,
      payload: recortar(r.payload),
      status: Number.isInteger(r.status) ? r.status : null,
      respuesta: recortar(r.respuesta),
      ms: Number.isInteger(r.ms) ? r.ms : null,
    })
  }
  return out
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
}

export function crearHandlerMovimientos(deps: DepsMovimientos) {
  const log = deps.log ?? (() => {})
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json(405, { ok: false, error: 'Método no permitido. Usar POST.' })
    if (!deps.tokenEsperado || deps.tokenEsperado.length < 32) {
      log('[sap-movimientos] ERROR de configuración: SAP_WORKER_TOKEN ausente o demasiado corto')
      return json(500, { ok: false, error: 'El endpoint no está configurado (falta el token del worker).' })
    }
    if (!tokenValido(req.headers.get('authorization'), deps.tokenEsperado)) {
      return json(401, { ok: false, error: 'Token inválido o ausente.' })
    }

    let body: Record<string, unknown>
    try {
      const b = await req.json()
      if (b === null || typeof b !== 'object' || Array.isArray(b)) throw new Error()
      body = b as Record<string, unknown>
    } catch {
      return json(400, { ok: false, error: 'El cuerpo no es un objeto JSON.' })
    }

    try {
      if (body.accion === 'tomar') {
        const lim = Number(body.limite ?? 5)
        const limite = Number.isInteger(lim) && lim > 0 ? Math.min(lim, 50) : 5
        const worker = typeof body.worker === 'string' ? body.worker.slice(0, 60) : null
        const movimientos = await deps.tomar(limite, worker, body.emisiones === true)
        return json(200, { ok: true, movimientos: movimientos ?? [] })
      }
      if (body.accion === 'resultado') {
        if (typeof body.id !== 'string' || !UUID.test(body.id)) return json(400, { ok: false, error: '"id" tiene que ser un UUID.' })
        if (typeof body.resultado !== 'string' || !RESULTADOS.includes(body.resultado)) {
          return json(400, { ok: false, error: `"resultado" tiene que ser uno de: ${RESULTADOS.join(', ')}.` })
        }
        const r = await deps.resultado({
          id: body.id,
          resultado: body.resultado,
          sapDocEntry: body.sapDocEntry ?? null,
          sapDocNum: body.sapDocNum ?? null,
          emisiones: Array.isArray(body.emisiones) ? body.emisiones : null,
          errorCodigo: typeof body.errorCodigo === 'string' ? body.errorCodigo : null,
          errorMensaje: typeof body.errorMensaje === 'string' ? body.errorMensaje : null,
          // v2.83: cada llamada al Service Layer (payload y respuesta) para auditar.
          traza: limpiarTraza(body.traza),
        })
        return json(200, r ?? { ok: true })
      }
      if (body.accion === 'ofs_a_leer' && deps.ofsALeer) {
        return json(200, { ok: true, ofs: (await deps.ofsALeer(10)) ?? [] })
      }
      if (body.accion === 'of_componentes' && deps.guardarComponentes) {
        const doc = Number(body.docEntry)
        if (!Number.isInteger(doc) || doc <= 0 || !Array.isArray(body.lineas) || body.lineas.length > 500) {
          return json(400, { ok: false, error: 'Se espera docEntry (entero) y lineas (lista).' })
        }
        const lineas = body.lineas.flatMap((l: unknown) => {
          const r = (l && typeof l === 'object' ? l : {}) as Record<string, unknown>
          const porUnidad = Number(r.porUnidad)
          if (typeof r.itemCode !== 'string' || !r.itemCode || !(porUnidad > 0)) return []
          const txt = (x: unknown, n: number) => (typeof x === 'string' && x ? x.slice(0, n) : null)
          return [{ linea: Number(r.linea) || 0, itemCode: r.itemCode.slice(0, 50), nombre: txt(r.nombre, 200), porUnidad, uom: txt(r.uom, 30), almacen: txt(r.almacen, 20) }]
        })
        return json(200, (await deps.guardarComponentes(doc, lineas)) ?? { ok: true })
      }
      if (body.accion === 'nombres_faltantes' && deps.nombresFaltantes) {
        return json(200, { ok: true, codigos: (await deps.nombresFaltantes()) ?? [] })
      }
      if (body.accion === 'nombres' && deps.guardarNombres) {
        const x = body.nombres
        if (x === null || typeof x !== 'object' || Array.isArray(x)) return json(400, { ok: false, error: '"nombres" tiene que ser un objeto { codigo: descripcion }.' })
        const limpio = Object.fromEntries(Object.entries(x).filter(([k, v]) => k.length <= 50 && typeof v === 'string' && v.trim()).slice(0, 500)) as Record<string, string>
        return json(200, (await deps.guardarNombres(limpio)) ?? { ok: true })
      }
      return json(400, { ok: false, error: '"accion" tiene que ser "tomar" o "resultado".' })
    } catch (e) {
      log(`[sap-movimientos] ERROR: ${e instanceof Error ? e.message : String(e)}`)
      return json(500, { ok: false, error: 'Falló la base. Reintentar.' })
    }
  }
}
