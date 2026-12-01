import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { useAuth } from '../../auth/AuthContext'
import { RESPONSABLES_LOGISTICA, responsablesDe } from '../../types'
import { guardarPersonalLogistica } from '../../sync/syncEngine'
import { fechaCorta } from '../../lib/time'
import {
  idPersonalLogistica, normalizarNombre, rosterLogistica, type PersonalLogistica,
} from '../../logistica/personal'

// ============================================================
// EQUIPO DE LOGÍSTICA (v2.71) — panel de Lorenzo.
//
// Alta y baja de las personas a las que Giuliano les asigna tareas. No son
// cuentas de login: son los nombres que aparecen en los selectores de Tareas
// logísticas, Tareas repetitivas, Cola de material y Materiales por estación.
//
// La baja NO borra: la persona deja de aparecer para asignar, pero sus tareas
// viejas siguen en los reportes. Antes de dar de baja se avisa si todavía tiene
// tareas abiertas o tareas repetitivas a su nombre (esas siguen generándose
// para él hasta que Giuliano las reasigne).
// ============================================================

export default function EquipoLogistica() {
  const { usuario } = useAuth()
  const personal = useLiveQuery(() => db.personalLogistica.toArray(), [])
  const tareas = useLiveQuery(() => db.tareasLogistica.toArray(), []) ?? []
  const plantillas = useLiveQuery(() => db.plantillasRecurrentes.toArray(), []) ?? []
  const rechazadas = useLiveQuery(
    async () => (await db.syncQueue.where('entidad').equals('personal_logistica').toArray()).filter((o) => !!o.errorSync),
    [],
  ) ?? []

  const [abierto, setAbierto] = useState(false)
  const [nuevo, setNuevo] = useState('')
  const [msg, setMsg] = useState('')

  const filas = useMemo(() => (personal ?? []).filter((p) => p.origen === 'logistica'), [personal])
  const roster = useMemo(() => rosterLogistica(personal ?? []), [personal])
  const deBaja = useMemo(
    () => filas.filter((p) => !p.activo).sort((a, b) => a.nombre.localeCompare(b.nombre)),
    [filas],
  )

  /** Lo que todavía está a nombre de alguien: tareas abiertas y repetitivas activas. */
  function pendientesDe(nombre: string) {
    const abiertas = tareas.filter((t) =>
      (t.origen ?? 'logistica') === 'logistica' && t.estado !== 'finalizada' && responsablesDe(t).includes(nombre))
    const repetitivas = plantillas.filter((p) =>
      (p.origen ?? 'logistica') === 'logistica' && p.activa && (p.responsables ?? []).includes(nombre))
    return { abiertas, repetitivas }
  }

  const ahora = () => new Date().toISOString()
  const filaDe = (nombre: string) => filas.find((p) => normalizarNombre(p.nombre) === normalizarNombre(nombre))

  /**
   * La primera vez que se toca el equipo, la tabla está vacía y la app usa la
   * lista fija. Antes de cambiar nada se guarda esa lista completa: si no, al
   * sumar a una sola persona, todos los demás desaparecerían de los selectores.
   */
  async function asegurarListaInicial(): Promise<PersonalLogistica[]> {
    if (filas.length > 0) return filas
    const creadas: PersonalLogistica[] = RESPONSABLES_LOGISTICA.map((nombre, i) => ({
      id: idPersonalLogistica(nombre), origen: 'logistica', nombre, activo: true, orden: i + 1,
      creadoEn: ahora(), actualizadoEn: ahora(), actualizadoPor: usuario?.usuario,
    }))
    for (const p of creadas) await guardarPersonalLogistica(p)
    return creadas
  }

  async function agregar() {
    const nombre = nuevo.trim().replace(/\s+/g, ' ')
    if (!nombre) { setMsg('Escribí el nombre.'); return }
    const base = await asegurarListaInicial()
    const existente = base.find((p) => normalizarNombre(p.nombre) === normalizarNombre(nombre))
    if (existente?.activo) { setMsg(`${existente.nombre} ya está en el equipo.`); return }
    if (existente) {
      // Volvió alguien que se había ido: se reactiva la MISMA fila (conserva su historia).
      await guardarPersonalLogistica({ ...existente, activo: true, actualizadoEn: ahora(), actualizadoPor: usuario?.usuario })
    } else {
      const orden = Math.max(0, ...base.map((p) => p.orden ?? 0)) + 1
      await guardarPersonalLogistica({
        id: idPersonalLogistica(nombre), origen: 'logistica', nombre, activo: true, orden,
        creadoEn: ahora(), actualizadoEn: ahora(), actualizadoPor: usuario?.usuario,
      })
    }
    setNuevo(''); setMsg('')
  }

  async function darDeBaja(nombre: string) {
    const { abiertas, repetitivas } = pendientesDe(nombre)
    const avisos: string[] = []
    if (abiertas.length) avisos.push(`· ${abiertas.length} tarea(s) abierta(s) a su nombre`)
    if (repetitivas.length) avisos.push(`· ${repetitivas.length} tarea(s) repetitiva(s) que se le van a seguir asignando: ${repetitivas.map((p) => p.titulo).join(', ')}`)
    const texto = `¿Dar de baja a ${nombre} del equipo de logística?\n\n` +
      'Deja de aparecer para asignarle tareas. Sus tareas viejas siguen en los reportes.' +
      (avisos.length ? `\n\nOJO, todavía tiene:\n${avisos.join('\n')}\n\nGiuliano las tiene que reasignar (en la tarea aparece como "de baja").` : '')
    if (!window.confirm(texto)) return
    const base = await asegurarListaInicial()
    const fila = base.find((p) => normalizarNombre(p.nombre) === normalizarNombre(nombre))
    if (!fila) return
    await guardarPersonalLogistica({ ...fila, activo: false, actualizadoEn: ahora(), actualizadoPor: usuario?.usuario })
  }

  async function reactivar(p: PersonalLogistica) {
    await guardarPersonalLogistica({ ...p, activo: true, actualizadoEn: ahora(), actualizadoPor: usuario?.usuario })
  }

  // Gente de baja que todavía tiene algo a su nombre: es lo que hay que reasignar.
  const colgados = deBaja
    .map((p) => ({ p, ...pendientesDe(p.nombre) }))
    .filter((x) => x.abiertas.length > 0 || x.repetitivas.length > 0)

  return (
    <div className="card" style={{ borderLeft: '5px solid var(--azul-claro)', marginBottom: 14 }}>
      <div className="card-header">
        <div>
          <div className="section-title" style={{ margin: 0 }}>👥 Equipo de logística</div>
          <div className="meta">
            {roster.activos.length} persona(s) para asignar tareas: {roster.activos.join(', ') || '—'}
          </div>
        </div>
        <div className="row-actions">
          <button className="btn" onClick={() => { setAbierto((v) => !v); setMsg('') }}>{abierto ? '▲ Cerrar' : '✎ Editar equipo'}</button>
        </div>
      </div>

      {rechazadas.length > 0 && (
        <div className="meta" style={{ color: 'var(--rojo)', marginTop: 8, fontWeight: 700 }}>
          ⛔ {rechazadas.length} cambio(s) del equipo no se pudieron subir al servidor. Se ven en este equipo pero no en
          las tablets. ¿Se corrió docs/supabase_logistica_personal_v2.71.sql?
        </div>
      )}

      {colgados.length > 0 && (
        <div className="meta" style={{ color: 'var(--naranja)', marginTop: 8 }}>
          {colgados.map(({ p, abiertas, repetitivas }) => (
            <div key={p.id}>
              ⚠ <strong>{p.nombre}</strong> está de baja y todavía tiene
              {abiertas.length ? ` ${abiertas.length} tarea(s) abierta(s)` : ''}
              {abiertas.length && repetitivas.length ? ' y' : ''}
              {repetitivas.length ? ` ${repetitivas.length} tarea(s) repetitiva(s) (${repetitivas.map((x) => x.titulo).join(', ')})` : ''}.
              Hay que reasignarlas.
            </div>
          ))}
        </div>
      )}

      {abierto && (
        <div style={{ marginTop: 12 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {roster.activos.map((nombre) => (
              <span key={nombre} className="estado-chip" style={{ background: 'var(--azul-claro)', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {nombre}
                <button className="btn" style={{ padding: '0 8px', minHeight: 0, fontSize: '.8rem' }}
                  title={`Dar de baja a ${nombre}`} onClick={() => void darDeBaja(nombre)}>✕ baja</button>
              </span>
            ))}
          </div>

          <div className="filtros" style={{ marginTop: 12 }}>
            <input className="input" value={nuevo} onChange={(e) => setNuevo(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void agregar() }}
              placeholder="Nombre de la persona nueva (ej. Nicolás)" style={{ flex: 1, minWidth: 200 }} />
            <button className="btn btn-primary" onClick={() => void agregar()}>＋ Sumar al equipo</button>
          </div>
          {msg && <div className="meta" style={{ marginTop: 6, color: 'var(--rojo)' }}>{msg}</div>}
          <div className="meta" style={{ marginTop: 6 }}>
            El nombre es el que va a ver Giuliano al asignar. No se puede editar después (las tareas guardan el nombre):
            si te equivocás, dalo de baja y cargalo de nuevo.
          </div>

          {deBaja.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div className="meta" style={{ fontWeight: 800 }}>De baja (sus tareas viejas siguen en los reportes)</div>
              {deBaja.map((p) => (
                <div key={p.id} className="meta" style={{ marginTop: 4, display: 'flex', gap: 8, alignItems: 'center' }}>
                  <span>· {p.nombre}{p.actualizadoPor ? ` — baja por ${p.actualizadoPor}` : ''} {fechaCorta(p.actualizadoEn)}</span>
                  <button className="btn" style={{ padding: '0 8px', minHeight: 0, fontSize: '.8rem' }} onClick={() => void reactivar(p)}>↑ Reactivar</button>
                </div>
              ))}
            </div>
          )}

          {!roster.editable && (
            <div className="meta" style={{ marginTop: 10 }}>
              Hoy se está usando la lista de respaldo del sistema. Con el primer cambio se guarda en la base y desde ahí se edita acá.
            </div>
          )}
        </div>
      )}
    </div>
  )
}
