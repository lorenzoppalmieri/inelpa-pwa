import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { SECTORES, sectorById, nombreSemielaborado, type SectorId, type Tarea } from '../../types'
import { useRosterLogistica } from '../../logistica/useRosterLogistica'
import { descripcionSemiTarea } from '../../data/catalogo'
import { formatoCantidad, recetaPorArticulo } from '../../lib/materiales'
import {
  deshacerPaso, marcarEnPreparacion, marcarEntregado, tableroEntregas, type ItemEntrega, type Urgencia,
} from '../../lib/preparacionMaterial'
import { programar } from '../../lib/programacion'
import { minutosLaboralesLogistica } from '../../lib/calendario'
import { fechaCorta, fmtDur, hhmm } from '../../lib/time'
import { eliminarPreparacionMaterial, guardarPreparacionMaterial } from '../../sync/syncEngine'
import { useAuth } from '../../auth/AuthContext'
import LotesTarea, { useLotesTarea } from '../LotesTarea'
import { controlEntrega, loteAutomatico, loteCerrado } from '../../lib/lotesComponentes'
import { hojasPreparacionHtml, imprimirHtml, type PedidoImpreso } from '../../lib/hojaPreparacion'
import RecibosSinLote from '../RecibosSinLote'

// ============================================================
// v2.58 — TABLERO DE ENTREGA DE MATERIALES (Logística).
//
// Antes (v2.57) era una lista de solo lectura con TODO lo que había que
// preparar. Ahora es un tablero de trabajo:
//
//   Por preparar  --[▶ Preparar]-->  En preparación  --[✓ Entregado]-->  (sale)
//
// Orden estratégico: urgente (el operario ya arrancó, o el arranque previsto
// pasó) > hoy > lo que viene, por hora prevista de arranque según la cascada
// del Gantt. El horizonte esconde lo lejano para que el pañol no se tape de
// trabajo que no corre. Las entregadas de hoy quedan plegadas abajo para
// revisar o deshacer. La lógica vive en lib/preparacionMaterial (testeada).
//
// Es el registro OPERATIVO de la entrega física: el movimiento de stock sigue
// siendo la transferencia de SAP sobre la OF.
// ============================================================

const HORIZONTES: { id: string; label: string; dias: number | null }[] = [
  { id: 'hoy', label: 'Hoy', dias: 0 },
  { id: 'manana', label: 'Hoy y mañana', dias: 1 },
  { id: '3d', label: 'Próximos 3 días', dias: 3 },
  { id: 'semana', label: 'Próxima semana', dias: 7 },
  { id: 'todo', label: 'Todo', dias: null },
]

const URGENCIA: Record<Urgencia, { txt: string; clase: string }> = {
  urgente: { txt: 'Urgente', clase: 'prep-chip urgente' },
  hoy: { txt: 'Hoy', clase: 'prep-chip hoy' },
  proxima: { txt: '', clase: 'prep-chip proxima' },
}

export default function MaterialesPorEstacion() {
  const { usuario } = useAuth()
  const tareas = useLiveQuery(() => db.tareas.toArray(), []) ?? []
  const maquinas = useLiveQuery(() => db.maquinas.toArray(), []) ?? []
  const usuarios = useLiveQuery(() => db.usuarios.toArray(), []) ?? []
  const ordenes = useLiveQuery(() => db.ordenes.toArray(), []) ?? []
  const lineas = useLiveQuery(() => db.materialesReceta.toArray(), []) ?? []
  const preparaciones = useLiveQuery(() => db.preparacionesMaterial.toArray(), []) ?? []

  const [sector, setSector] = useState<'todos' | SectorId>('todos')
  const [horizonte, setHorizonte] = useState('manana')
  const [responsable, setResponsable] = useState('')
  const { activos: equipo } = useRosterLogistica()   // v2.71: equipo editable
  const [guardando, setGuardando] = useState<string | null>(null)
  const [msg, setMsg] = useState('')

  // Reloj de minuto: la urgencia y el "hace X min" se actualizan solos.
  const [ahoraMs, setAhoraMs] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setAhoraMs(Date.now()), 60000); return () => clearInterval(id) }, [])
  const ahora = useMemo(() => new Date(ahoraMs), [ahoraMs])

  // Escriben logística y planificación (misma regla que la base, RLS v2.58).
  const puedeOperar = usuario?.rol === 'logistica' || usuario?.rol === 'planificador'

  const nombreMaquina = useMemo(() => { const m = new Map(maquinas.map((x) => [x.id, x.nombre])); return (id: string) => m.get(id) ?? id }, [maquinas])
  const nombreOperario = useMemo(() => { const m = new Map(usuarios.map((x) => [x.id, x.nombre])); return (id: string) => m.get(id) ?? id }, [usuarios])
  const nroOrden = useMemo(() => new Map(ordenes.map((o) => [o.id, o.nroOrden])), [ordenes])
  const recetas = useMemo(() => recetaPorArticulo(lineas), [lineas])

  // Arranque previsto: la MISMA cascada que dibuja el Gantt.
  const planes = useMemo(
    () => programar(tareas, new Date(ahoraMs).toISOString(), undefined, { nombreOperario }),
    [tareas, ahoraMs, nombreOperario],
  )
  const dias = HORIZONTES.find((h) => h.id === horizonte)?.dias ?? null
  const tablero = useMemo(
    () => tableroEntregas(tareas, preparaciones, recetas, planes, ahora, { sectorId: sector === 'todos' ? undefined : sector, horizonteDias: dias }),
    [tareas, preparaciones, recetas, planes, ahora, sector, dias],
  )
  const urgentes = tablero.porPreparar.filter((i) => i.urgencia === 'urgente').length
    + tablero.enPreparacion.filter((i) => i.urgencia === 'urgente').length
  const sinNombre = useMemo(() => new Set(lineas.filter((l) => !l.childName).map((l) => l.childCode)).size, [lineas])

  // v2.94: entregadas cuyo trabajo sigue abierto: si quedó un lote sin cargar, se ve.
  const entregadasAbiertas = useMemo(() => {
    const ids = new Set(preparaciones.filter((p) => p.estado === 'entregado').map((p) => p.id))
    return tareas.filter((t) => ids.has(t.id) && t.estado !== 'finalizada')
  }, [tareas, preparaciones])

  async function preparar(i: ItemEntrega) {
    setGuardando(i.tarea.id); setMsg('')
    await guardarPreparacionMaterial(marcarEnPreparacion(i.tarea, i.prep, responsable || usuario?.nombre, usuario?.nombre, new Date().toISOString()))
    setGuardando(null)
  }
  async function entregar(i: ItemEntrega) {
    setGuardando(i.tarea.id); setMsg('')
    await guardarPreparacionMaterial(marcarEntregado(i.tarea, i.prep, responsable || undefined, usuario?.nombre, new Date().toISOString()))
    setGuardando(null)
    setMsg(`✓ Entregado en ${nombreMaquina(i.tarea.maquinaId)}.`)
  }
  async function deshacer(i: ItemEntrega) {
    if (!i.prep) return
    // v2.95: lo que ya se descontó en SAP no vuelve atrás desde la PWA.
    if (i.etapa === 'entregado' && (await db.lotesConsumo.where('tareaId').equals(i.tarea.id).toArray()).some(loteCerrado)) {
      window.alert('Los materiales de esta entrega ya se emitieron en SAP.\n\nPara devolverlos hay que hacer la devolución en SAP.')
      return
    }
    setGuardando(i.tarea.id); setMsg('')
    const atras = deshacerPaso(i.prep, new Date().toISOString())
    if (atras) await guardarPreparacionMaterial(atras)
    else await eliminarPreparacionMaterial(i.prep.id)
    setGuardando(null)
  }

  // v2.97: hoja de preparación en papel (se tilda y se firma a mano).
  async function imprimir(items: ItemEntrega[]) {
    const pedidos: PedidoImpreso[] = []
    for (const i of items) {
      const t = i.tarea
      const orden = ordenes.find((o) => o.id === t.ordenId)
      const of = orden?.sapDocEntry ? await db.ofComponentes.get(String(orden.sapDocEntry)) : undefined
      const cargados = await db.lotesConsumo.where('tareaId').equals(t.id).toArray()
      const lotes = new Map<string, string>()
      for (const m of i.materiales) if (m.emisionManual) lotes.set(m.codigo, '')
      for (const l of of?.lineas ?? []) lotes.set(l.itemCode, loteAutomatico(l))
      for (const c of cargados) lotes.set(c.itemCode, c.lotes.map((l) => l.lote).join(', '))
      pedidos.push({
        of: orden?.nroOrden, titulo: nombreSemielaborado(t, descripcionSemiTarea(t)), cantidad: i.unidades,
        estacion: nombreMaquina(t.maquinaId), sector: sectorById(t.sectorId).nombre,
        arranque: i.inicioISO ? `${fechaCorta(i.inicioISO)} ${hhmm(i.inicioISO)}` : 'sin fecha',
        prepara: i.prep?.responsable ?? (responsable || undefined), nroSerie: t.nroTransformador, complemento: i.complemento,
        materiales: i.materiales, lotes,
      })
    }
    const hoy = new Date().toISOString()
    imprimirHtml(hojasPreparacionHtml(pedidos, `${fechaCorta(hoy)} ${hhmm(hoy)}`))
  }

  const comunes = {
    ahora, puedeOperar, guardando, nombreMaquina, nombreOperario, nroOrden,
    onPreparar: preparar, onEntregar: entregar, onDeshacer: deshacer, onImprimir: (i: ItemEntrega) => imprimir([i]),
  }

  return (
    <div>
      <div className="logi-kpis">
        <div className={'logi-kpi' + (urgentes > 0 ? ' prio-alta' : '')}><div className="n">{urgentes}</div><div className="l">Urgentes</div></div>
        <div className="logi-kpi prio-media"><div className="n">{tablero.porPreparar.length}</div><div className="l">Por preparar</div></div>
        <div className="logi-kpi prio-baja"><div className="n">{tablero.enPreparacion.length}</div><div className="l">En preparación</div></div>
        <div className="logi-kpi"><div className="n">{tablero.entregadasHoy.length}</div><div className="l">Entregadas hoy</div></div>
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10, alignItems: 'center' }}>
        <select className="input" value={horizonte} onChange={(e) => setHorizonte(e.target.value)} style={{ maxWidth: 200 }} title="Hasta cuándo mirar">
          {HORIZONTES.map((h) => <option key={h.id} value={h.id}>{h.label}</option>)}
        </select>
        <select className="input" value={sector} onChange={(e) => setSector(e.target.value as 'todos' | SectorId)} style={{ maxWidth: 260 }}>
          <option value="todos">Todos los sectores</option>
          {SECTORES.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
        </select>
        {puedeOperar && (
          <select className="input" value={responsable} onChange={(e) => setResponsable(e.target.value)} style={{ maxWidth: 220 }} title="Quién prepara">
            <option value="">Prepara: {usuario?.nombre ?? 'yo'}</option>
            {equipo.map((r) => <option key={r} value={r}>Prepara: {r}</option>)}
          </select>
        )}
      </div>

      <div className="meta" style={{ marginBottom: 12 }}>
        Receta de SAP × cantidad de cada tarea, ordenado por urgencia y arranque previsto (Gantt). Al tocar «Entregado» se emiten en SAP los materiales con lote.
        {sinNombre > 0 && <> · {sinNombre} material(es) se ven con el código porque SAP todavía no mandó ese artículo.</>}
        {!puedeOperar && <> · Solo lectura para tu usuario.</>}
      </div>
      {msg && <div className="meta" style={{ marginBottom: 10, color: 'var(--estado-fin)' }}>{msg}</div>}

      {puedeOperar && <RecibosSinLote />}
      {puedeOperar && entregadasAbiertas.map((t) => (
        <EntregadaSinLote key={t.id} tarea={t} titulo={`${nombreMaquina(t.maquinaId)}${t.ordenId && nroOrden.get(t.ordenId) ? ` · OF ${nroOrden.get(t.ordenId)}` : ''}`} />
      ))}

      <div className="prep-tablero">
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div className="section-title">Por preparar ({tablero.porPreparar.length})</div>
            {tablero.porPreparar.length > 1 && <button type="button" className="btn-link" onClick={() => void imprimir(tablero.porPreparar)}>🖨 Imprimir todas</button>}
          </div>
          {tablero.porPreparar.length === 0 && <div className="empty">Nada por preparar en este horizonte.</div>}
          {tablero.porPreparar.map((i) => <TarjetaEntrega key={i.tarea.id} i={i} {...comunes} />)}
          {tablero.fueraDeHorizonte > 0 && (
            <div className="meta" style={{ marginTop: 6 }}>
              {tablero.fueraDeHorizonte} más para después.{' '}
              <button type="button" className="btn-link" onClick={() => setHorizonte('todo')}>Ver todo</button>
            </div>
          )}
        </section>
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div className="section-title">En preparación ({tablero.enPreparacion.length})</div>
            {tablero.enPreparacion.length > 1 && <button type="button" className="btn-link" onClick={() => void imprimir(tablero.enPreparacion)}>🖨 Imprimir todas</button>}
          </div>
          {tablero.enPreparacion.length === 0 && <div className="empty">No hay entregas en preparación.</div>}
          {tablero.enPreparacion.map((i) => <TarjetaEntrega key={i.tarea.id} i={i} {...comunes} />)}
        </section>
      </div>

      {tablero.entregadasHoy.length > 0 && (
        <details className="materiales-tarea" style={{ marginTop: 16 }}>
          <summary>✓ Entregadas hoy ({tablero.entregadasHoy.length})</summary>
          <table className="tabla-detalle">
            <thead><tr><th>Hora</th><th>Estación</th><th>Qué</th><th>Responsable</th><th className="num">Preparación</th><th></th></tr></thead>
            <tbody>
              {tablero.entregadasHoy.map((i) => (
                <tr key={i.tarea.id}>
                  <td>{hhmm(i.prep?.entregadoEn)}</td>
                  <td>{nombreMaquina(i.tarea.maquinaId)}</td>
                  <td style={{ whiteSpace: 'normal' }}>
                    {i.tarea.ordenId && nroOrden.get(i.tarea.ordenId) ? `OF ${nroOrden.get(i.tarea.ordenId)} · ` : ''}
                    {nombreSemielaborado(i.tarea, descripcionSemiTarea(i.tarea))} · {formatoCantidad(i.prep?.unidadesEntregadas ?? i.unidades)} u.
                  </td>
                  <td>{i.prep?.responsable ?? '—'}</td>
                  <td className="num">{fmtDur(minutosLaboralesLogistica(i.prep?.preparandoEn, i.prep?.entregadoEn))}</td>
                  <td>{puedeOperar && <button className="btn" disabled={guardando === i.tarea.id} onClick={() => void deshacer(i)} title="Volver a En preparación">↩</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  )
}

/** Ya entregada pero con lotes sin cargar. Completa = no se dibuja. */
function EntregadaSinLote({ tarea, titulo }: { tarea: Tarea; titulo: string }) {
  const { faltan } = useLotesTarea(tarea)
  if (faltan.length === 0) return null
  return (
    <details className="card" style={{ marginBottom: 10 }}>
      <summary>⚠ Entregada sin {faltan.length} lote(s): <strong>{titulo}</strong> · {nombreSemielaborado(tarea, descripcionSemiTarea(tarea))}</summary>
      <LotesTarea tarea={tarea} />
    </details>
  )
}

/** "hoy 15:00" · "vie. 20/11 07:00" */
function cuando(iso: string | undefined, ahora: Date): string {
  if (!iso) return 'sin fecha'
  const d = new Date(iso)
  const mismoDia = d.toLocaleDateString('en-CA') === ahora.toLocaleDateString('en-CA')
  return mismoDia ? `hoy ${hhmm(iso)}` : `${d.toLocaleDateString('es-AR', { weekday: 'short' })} ${fechaCorta(iso)} ${hhmm(iso)}`
}

// Fuera del componente padre A PROPÓSITO: si se definiera adentro, React la
// trataría como un componente nuevo en cada render (cada minuto, cada cambio
// en vivo) y el desplegable de materiales se cerraría solo.
function TarjetaEntrega({ i, ahora, puedeOperar, guardando, nombreMaquina, nombreOperario, nroOrden, onPreparar, onEntregar, onDeshacer, onImprimir }: {
  i: ItemEntrega
  ahora: Date
  puedeOperar: boolean
  guardando: string | null
  nombreMaquina: (id: string) => string
  nombreOperario: (id: string) => string
  nroOrden: Map<string, string>
  onPreparar: (i: ItemEntrega) => Promise<void>
  onEntregar: (i: ItemEntrega) => Promise<void>
  onDeshacer: (i: ItemEntrega) => Promise<void>
  onImprimir: (i: ItemEntrega) => Promise<void>
}) {
  const t = i.tarea
  const u = URGENCIA[i.urgencia]
  const ocupado = guardando === t.id
  // v3.02: el lote es OBLIGATORIO para entregar (lib/lotesComponentes.controlEntrega).
  const lotes = useLotesTarea(t)
  function entregar() {
    if (!lotes.listo) return
    const control = controlEntrega(lotes.faltan, lotes.sinLeer)
    if (control === 'faltan') {
      window.alert(`No se puede entregar: faltan los lotes de:\n\n${lotes.faltan.map((f) => `• ${f.nombre ?? f.itemCode}`).join('\n')}\n\nCargá cada lote, tocá «Guardar lote» y después «Entregado».`)
      return
    }
    if (control === 'sin_leer' && !window.confirm('SAP todavía no informó qué materiales de esta OF llevan lote. Suele tardar unos 2 minutos: conviene cancelar y esperar.\n\nSi pasó más tiempo, avisá a Sistemas. ¿Entregar igual y cargar los lotes después?')) return
    void onEntregar(i)
  }
  const enCurso = t.estado === 'en_proceso' || t.estado === 'pausada'
  return (
    <div className={'prep-card' + (i.urgencia === 'urgente' ? ' es-urgente' : '')}>
      <div className="prep-card-top">
        <span className={u.clase}>{u.txt || cuando(i.inicioISO, ahora)}</span>
        <strong>{nombreMaquina(t.maquinaId)}</strong>
        <span className="meta">{sectorById(t.sectorId).nombre}</span>
        <button type="button" className="btn" style={{ marginLeft: 'auto' }} title="Hoja para tildar y firmar a mano" onClick={() => void onImprimir(i)}>🖨 Imprimir</button>
      </div>
      <div className="prep-card-titulo">
        {t.ordenId && nroOrden.get(t.ordenId) ? <>OF {nroOrden.get(t.ordenId)} · </> : null}
        {nombreSemielaborado(t, descripcionSemiTarea(t))}
      </div>
      <div className="meta">
        <strong>{formatoCantidad(i.unidades)} u.</strong>
        {i.complemento && <span className="prep-chip complemento" style={{ marginLeft: 6 }}>Complemento</span>}
        {' · '}
        {enCurso
          ? <>En curso{t.operarioId ? ` · ${nombreOperario(t.operarioId)}` : ''}{t.estado === 'pausada' ? ' (pausada)' : ''}</>
          : <>Arranque previsto {cuando(i.inicioISO, ahora)}</>}
      </div>
      {i.etapa === 'en_preparacion' && i.prep?.preparandoEn && (
        <div className="meta" style={{ marginTop: 4 }}>
          🚚 Preparando{i.prep.responsable ? `: ${i.prep.responsable}` : ''} · hace {fmtDur(minutosLaboralesLogistica(i.prep.preparandoEn, ahora.toISOString()))}
        </div>
      )}
      <details className="materiales-tarea" open={i.urgencia === 'urgente' || undefined}>
        <summary>📦 {i.materiales.length} material(es)</summary>
        <table className="tabla-detalle">
          <tbody>
            {i.materiales.map((m) => (
              <tr key={`${m.codigo}|${m.unidad}`}>
                <td style={{ whiteSpace: 'normal' }}>
                  {m.nombre}{m.esSemielaborado && <span className="meta"> · semielaborado</span>}
                  {/* v2.72: en SAP se emite a mano antes del recibo de producción. */}
                  {m.emisionManual && <span className="prep-chip hoy" style={{ marginLeft: 6 }} title="En SAP este componente se emite a mano antes del recibo">Emisión manual</span>}
                </td>
                <td className="num">{formatoCantidad(m.cantidad)} {m.unidad}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {puedeOperar && i.etapa === 'en_preparacion' && <LotesTarea tarea={t} />}
      {puedeOperar && (
        <div className="prep-acciones">
          {i.etapa === 'por_preparar' && (
            <button className="btn btn-primary" disabled={ocupado} onClick={() => void onPreparar(i)}>▶ Preparar</button>
          )}
          {i.etapa === 'en_preparacion' && (
            <>
              <button className="btn btn-primary prep-btn-ok" disabled={ocupado} onClick={entregar}>✓ Entregado</button>
              <button className="btn" disabled={ocupado} onClick={() => void onDeshacer(i)} title="Volver a Por preparar">↩</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

