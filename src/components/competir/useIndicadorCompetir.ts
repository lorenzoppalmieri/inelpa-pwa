import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabaseClient'
import { rangoMesISO } from '../../lib/competir'
import { fechaLocalISO } from '../../lib/time'

// ============================================================
// v2.77 — Datos del banner "¡Multipliquemos para poder competir!".
//
// Vienen del SERVIDOR (función `indicador_competencia`), no de Dexie: no todos
// los equipos tienen el laboratorio en su tablet. v2.78: el número son los
// trafos ENSAYADOS Y APROBADOS por Laboratorio en el mes.
//
// Offline: se guarda el último valor en localStorage y se muestra ese, con la
// hora en que se trajo. Se refresca cada 10 minutos, al volver la conexión, al
// volver a la pestaña y cuando el planificador cambia la dotación.
// ============================================================

export interface DatosCompetir {
  /** 'YYYY-MM' del conteo. */
  mes: string
  /** Trafos aprobados por Laboratorio en el mes. */
  aprobados: number
  dotacion: number
  dotacionActualizadaEn?: string
  dotacionActualizadaPor?: string
  /** Cuándo se trajo del servidor (ISO). */
  traidoEn: string
}

// v2.78: clave nueva. La v1 guardaba lo encubado; no se puede mostrar como aprobados.
const CLAVE_CACHE = 'inelpa.competir.v2'
const CADA_MS = 10 * 60 * 1000
const MIN_ENTRE_PEDIDOS_MS = 60 * 1000

/** Lo dispara la pestaña Colaboradores al guardar, para refrescar sin esperar. */
export const EVENTO_REFRESCAR_COMPETIR = 'inelpa:competir-refrescar'

export const mesActual = (d: Date = new Date()) => fechaLocalISO(d).slice(0, 7)

function leerCache(): DatosCompetir | null {
  try {
    const raw = localStorage.getItem(CLAVE_CACHE)
    return raw ? (JSON.parse(raw) as DatosCompetir) : null
  } catch {
    return null
  }
}

interface RespuestaRpc {
  aprobados?: number | string | null
  dotacion?: number | string | null
  dotacion_actualizada_en?: string | null
  dotacion_actualizada_por?: string | null
}

export function useIndicadorCompetir(): { datos: DatosCompetir | null; sinConexion: boolean } {
  const [datos, setDatos] = useState<DatosCompetir | null>(leerCache)
  const [sinConexion, setSinConexion] = useState(false)
  const ultimoPedido = useRef(0)

  const traer = useCallback(async (forzar = false) => {
    if (!supabase) return
    const ahora = Date.now()
    if (!forzar && ahora - ultimoPedido.current < MIN_ENTRE_PEDIDOS_MS) return
    ultimoPedido.current = ahora
    const hoy = new Date()
    const { desdeISO, hastaISO } = rangoMesISO(hoy)
    try {
      const { data, error } = await supabase.rpc('indicador_competencia', { p_desde: desdeISO, p_hasta: hastaISO })
      if (error || !data) { setSinConexion(true); return }
      const r = data as RespuestaRpc
      // Base con la función vieja (v2.77, sin 'aprobados'): no se muestra nada
      // antes que mostrar lo encubado como si fuera lo aprobado.
      if (r.aprobados === undefined) { setSinConexion(true); return }
      const nuevo: DatosCompetir = {
        mes: mesActual(hoy),
        aprobados: Number(r.aprobados) || 0,
        dotacion: Number(r.dotacion) || 0,
        dotacionActualizadaEn: r.dotacion_actualizada_en ?? undefined,
        dotacionActualizadaPor: r.dotacion_actualizada_por ?? undefined,
        traidoEn: new Date().toISOString(),
      }
      setDatos(nuevo)
      setSinConexion(false)
      try { localStorage.setItem(CLAVE_CACHE, JSON.stringify(nuevo)) } catch { /* sin espacio: no importa */ }
    } catch {
      setSinConexion(true)
    }
  }, [])

  useEffect(() => {
    void traer(true)
    const id = window.setInterval(() => void traer(), CADA_MS)
    const alVolver = () => void traer()
    const forzado = () => void traer(true)
    const alMirar = () => { if (document.visibilityState === 'visible') void traer() }
    window.addEventListener('online', alVolver)
    window.addEventListener(EVENTO_REFRESCAR_COMPETIR, forzado)
    document.addEventListener('visibilitychange', alMirar)
    return () => {
      window.clearInterval(id)
      window.removeEventListener('online', alVolver)
      window.removeEventListener(EVENTO_REFRESCAR_COMPETIR, forzado)
      document.removeEventListener('visibilitychange', alMirar)
    }
  }, [traer])

  return { datos, sinConexion }
}
