import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { supabase } from '../../lib/supabaseClient'
import { useAuth } from '../../auth/AuthContext'
import { fechaCorta, hhmm } from '../../lib/time'
import BannerCompetir from '../competir/BannerCompetir'
import { EVENTO_REFRESCAR_COMPETIR } from '../competir/useIndicadorCompetir'

// ============================================================
// v2.77 — COLABORADORES (dotación de la planta).
//
// Es el denominador del ratio "¡Multipliquemos para poder competir!": cuántos
// somos hoy. No sale de la tabla de usuarios porque ahí no está toda la gente
// (administración, ventas, etc.): la carga a mano el planificador.
//
// Se guarda directo en Supabase (`app_parametros`), no por la cola offline: es
// un número de configuración que se cambia pocas veces y conviene saber en el
// momento si se guardó. Sin conexión, avisa y no guarda.
// ============================================================

const CLAVE = 'dotacion_colaboradores'

interface FilaParametro { valor: number | string; actualizado_en: string | null; actualizado_por: string | null }

export default function PanelDotacion() {
  const { usuario } = useAuth()
  const operariosApp = useLiveQuery(
    () => db.usuarios.filter((u) => u.rol === 'operario' && u.activo).count(), [],
  ) ?? 0

  const [guardado, setGuardado] = useState<number | null>(null)
  const [borrador, setBorrador] = useState('')
  const [info, setInfo] = useState<{ en?: string; por?: string }>({})
  const [msg, setMsg] = useState('')
  const [ocupado, setOcupado] = useState(false)

  async function cargar() {
    if (!supabase) { setMsg('Sin conexión con la base.'); return }
    const { data, error } = await supabase.from('app_parametros')
      .select('valor, actualizado_en, actualizado_por').eq('clave', CLAVE).maybeSingle()
    if (error) {
      setMsg('No se pudo leer la dotación. ¿Se corrió el SQL v2.77 en esta base?')
      return
    }
    const f = data as FilaParametro | null
    const n = f ? Number(f.valor) : 0
    setGuardado(n)
    setBorrador(String(n))
    setInfo({ en: f?.actualizado_en ?? undefined, por: f?.actualizado_por ?? undefined })
  }

  useEffect(() => { void cargar() }, [])

  const n = Number(borrador)
  const valido = borrador.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 9999
  const cambio = valido && n !== guardado

  function sumar(delta: number) {
    const base = Number.isInteger(n) ? n : (guardado ?? 0)
    setBorrador(String(Math.max(1, base + delta)))
    setMsg('')
  }

  async function guardar() {
    if (!supabase || !cambio || !usuario) return
    if (!navigator.onLine) { setMsg('Sin conexión: la dotación se guarda solo con internet.'); return }
    setOcupado(true)
    const { data, error } = await supabase.from('app_parametros')
      .upsert({ clave: CLAVE, valor: n, actualizado_en: new Date().toISOString(), actualizado_por: usuario.usuario }, { onConflict: 'clave' })
      .select('valor')
    setOcupado(false)
    // Con RLS, un rechazo de UPDATE no siempre es un error: vuelve sin filas.
    if (error || !data || data.length === 0) {
      setMsg('No se guardó. Solo el planificador puede cambiar la dotación (o falta correr el SQL v2.77).')
      return
    }
    const antes = guardado
    await cargar()
    window.dispatchEvent(new Event(EVENTO_REFRESCAR_COMPETIR))
    setMsg(`Guardado: ${n} colaboradores${antes != null ? ` (antes ${antes})` : ''}. Las tablets lo toman en los próximos minutos.`)
  }

  const boton = (txt: string, delta: number) => (
    <button type="button" className="btn" style={{ minWidth: 56, minHeight: 56, fontSize: '1.6rem', fontWeight: 900 }}
      onClick={() => sumar(delta)} disabled={ocupado}>{txt}</button>
  )

  return (
    <>
      <div className="card">
        <div className="section-title" style={{ marginTop: 0 }}>Colaboradores</div>
        <div className="meta" style={{ marginBottom: 12 }}>
          Cuántos somos hoy. Es el número que divide los transformadores aprobados por Laboratorio en el banner
          <strong> “¡Multipliquemos para poder competir!”</strong>. Sumá o restá cuando entra o se va alguien.
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {boton('−', -1)}
          <input
            className="input"
            inputMode="numeric"
            value={borrador}
            onChange={(e) => { setBorrador(e.target.value.replace(/[^0-9]/g, '')); setMsg('') }}
            aria-label="Cantidad de colaboradores"
            style={{ width: 120, fontSize: '2rem', fontWeight: 900, textAlign: 'center', minHeight: 56 }}
          />
          {boton('+', 1)}
          <button type="button" className="btn btn-primary" style={{ minHeight: 56 }} onClick={() => void guardar()} disabled={!cambio || ocupado}>
            {ocupado ? 'Guardando…' : 'Guardar'}
          </button>
          {cambio && (
            <button type="button" className="btn" style={{ minHeight: 56 }} onClick={() => { setBorrador(String(guardado ?? '')); setMsg('') }}>
              Deshacer
            </button>
          )}
        </div>

        {!valido && borrador !== '' && <div className="meta" style={{ marginTop: 8, color: 'var(--rojo)' }}>Tiene que ser un número entero de 1 a 9999.</div>}
        <div className="meta" style={{ marginTop: 10 }}>
          {guardado != null && <>Vigente: <strong>{guardado}</strong>{info.en ? ` · cambiado el ${fechaCorta(info.en)} ${hhmm(info.en)}${info.por ? ` por ${info.por}` : ''}` : ''}. </>}
          Referencia: hay {operariosApp} operarios activos con usuario en la app (la dotación cuenta a todos, no solo a ellos).
        </div>
        {msg && <div className="meta" style={{ marginTop: 8 }}>{msg}</div>}
      </div>

      <div className="section-title">Así lo ven los colaboradores</div>
      <BannerCompetir sinPlegar />
    </>
  )
}
