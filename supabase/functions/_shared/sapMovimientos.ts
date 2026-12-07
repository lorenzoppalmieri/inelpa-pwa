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
//          "errorMensaje": "..." }
//        -> 200 { ok: true }
//
// Puro (dependencias por parámetro), igual que sapHandler: se prueba sin Deno.
// ============================================================
import { tokenValido } from './sapHandler.ts'

export interface DepsMovimientos {
  tokenEsperado: string | undefined
  tomar: (limite: number, worker: string | null) => Promise<unknown>
  resultado: (p: Record<string, unknown>) => Promise<unknown>
  log?: (linea: string) => void
}

const RESULTADOS = ['ok', 'reintentar', 'error', 'incierto']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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
        const movimientos = await deps.tomar(limite, worker)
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
        })
        return json(200, r ?? { ok: true })
      }
      return json(400, { ok: false, error: '"accion" tiene que ser "tomar" o "resultado".' })
    } catch (e) {
      log(`[sap-movimientos] ERROR: ${e instanceof Error ? e.message : String(e)}`)
      return json(500, { ok: false, error: 'Falló la base. Reintentar.' })
    }
  }
}
