import { useEffect, useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import type { LotesConsumo, Tarea } from '../types'
import { useAuth } from '../auth/AuthContext'
import { supabase } from '../lib/supabaseClient'
import { MAX_LOTE } from '../lib/loteProducido'
import { formatoCantidad, unidadCorta } from '../lib/materiales'
import {
  CARGA_AUTOMATICA, componentesPedidos, componentesSinLote, idLotesConsumo, leerFilas, loteCerrado, lotesAutomaticos, totalLotes,
  type ComponentePedido, type FilaLote,
} from '../lib/lotesComponentes'
import { guardarLotesConsumo } from '../sync/syncEngine'
import { reintentarEmision } from '../lib/reintentoSap'

/** Lo que hay que cargar en una tarea y lo que falta. */
export function useLotesTarea(tarea: Tarea) {
  const datos = useLiveQuery(async () => {
    const orden = tarea.ordenId ? await db.ordenes.get(tarea.ordenId) : undefined
    const of = orden?.sapDocEntry ? await db.ofComponentes.get(String(orden.sapDocEntry)) : undefined
    // Pintar una cuba no consume los materiales de soldarla.
    const propia = !!orden?.sapDocEntry && tarea.tipo !== 'reparacion' && !tarea.esPrototipo && tarea.componenteCodigo === orden.itemCode
    return { lineas: propia && of ? of.lineas : [], sinLeer: propia && !of, cargados: await db.lotesConsumo.where('tareaId').equals(tarea.id).toArray() }
  }, [tarea.id, tarea.ordenId, tarea.tipo, tarea.esPrototipo, tarea.componenteCodigo])
  return useMemo(() => {
    const pedidos = componentesPedidos(datos?.lineas, tarea)
    const cargados = datos?.cargados ?? []
    return { listo: !!datos, sinLeer: !!datos?.sinLeer, pedidos, cargados, faltan: componentesSinLote(pedidos, cargados) }
  }, [datos, tarea])
}

/**
 * v3.06: guarda solo el lote 001 de los insumos que todavía no tienen registro.
 * Con señal se pregunta antes a la base: recién abierta la app, los lotes ya
 * cargados pueden no haber bajado y se pisarían con 001.
 */
function useLotesAutomaticos(tarea: Tarea, listo: boolean, pedidos: ComponentePedido[], cargados: LotesConsumo[]) {
  const [vuelta, setVuelta] = useState(0)
  const pendientes = listo ? lotesAutomaticos(tarea, pedidos, cargados.map((c) => c.itemCode), '').map((l) => l.itemCode).join(',') : ''
  useEffect(() => {
    if (!pendientes) return
    let vivo = true
    let reloj: ReturnType<typeof setTimeout> | undefined
    void (async () => {
      const conRegistro = new Set<string>()
      if (supabase && navigator.onLine) {
        const { data, error } = await supabase.from('lotes_consumo').select('item_code').eq('tarea_id', tarea.id)
        if (error) { if (vivo) reloj = setTimeout(() => setVuelta((v) => v + 1), 15000); return }
        for (const x of (data ?? []) as { item_code: string }[]) conRegistro.add(x.item_code)
      }
      if (!vivo) return
      for (const c of await db.lotesConsumo.where('tareaId').equals(tarea.id).toArray()) conRegistro.add(c.itemCode)
      for (const l of lotesAutomaticos(tarea, pedidos, conRegistro, new Date().toISOString())) await guardarLotesConsumo(l)
    })()
    return () => { vivo = false; if (reloj) clearTimeout(reloj) }
    // `pendientes` resume tarea, pedidos y cargados: con las listas se dispararía en cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tarea.id, pendientes, vuelta])
}

// ============================================================
// v2.93 — Carga del lote de los componentes de emisión manual de UNA tarea.
// Solo Logística: la emisión es suya; el operario hace el recibo (28/12/2026).
// ============================================================
export default function LotesTarea({ tarea }: { tarea: Tarea }) {
  const { listo, pedidos, cargados, faltan } = useLotesTarea(tarea)
  useLotesAutomaticos(tarea, listo, pedidos, cargados)
  if (!listo || pedidos.length === 0) return null
  return (
    <div className="bobinado-box">
      <div style={{ fontWeight: 700, marginBottom: 6 }}>
        Lotes para la emisión{' '}
        {faltan.length === 0
          ? <span className="prep-chip entregado">✓ Completo</span>
          : <span className="prep-chip urgente">Faltan {faltan.length} de {pedidos.length}</span>}
      </div>
      {pedidos.map((p) => (
        <Componente key={p.itemCode} tarea={tarea} p={p} cargado={cargados.find((c) => c.itemCode === p.itemCode)} />
      ))}
    </div>
  )
}

interface LoteProducido { lote: string; disponible: number; nro_of: string | null; en_sap: boolean }
const OTRO = '\u0000otro'

const aFilas = (c?: LotesConsumo): FilaLote[] =>
  c?.lotes.length ? c.lotes.map((l) => ({ lote: l.lote, cantidad: String(l.cantidad).replace('.', ',') })) : [{ lote: '', cantidad: '' }]

function Componente({ tarea, p, cargado }: { tarea: Tarea; p: ComponentePedido; cargado?: LotesConsumo }) {
  const { usuario } = useAuth()
  const [filas, setFilas] = useState<FilaLote[]>(() => aFilas(cargado))
  const [tocado, setTocado] = useState(false)
  const [error, setError] = useState('')
  const [reintentando, setReintentando] = useState(false)
  const [sugeridos, setSugeridos] = useState<string[]>([])
  const lista = `lotes-${tarea.id}-${p.itemCode}`
  const unidad = unidadCorta(p.uom)

  // Si lo cargó otro equipo mientras tanto, se ve; lo que se está tipeando no se pisa.
  useEffect(() => { if (!tocado) setFilas(aFilas(cargado)) }, [cargado, tocado])

  // v2.99: el lote de un semielaborado lo puso Producción al terminarlo: se elige de
  // la lista. Se escribe solo si no está (stock anterior a la PWA) o sin conexión.
  const [hechos, setHechos] = useState<LoteProducido[]>([])
  const [aMano, setAMano] = useState(false)
  useEffect(() => {
    if (!p.semi || !supabase) return
    let vivo = true
    void supabase.rpc('lotes_producidos', { p_item: p.itemCode, p_tarea: tarea.id }).then(({ data }) => {
      if (vivo && Array.isArray(data)) setHechos((data as LoteProducido[]).map((x) => ({ ...x, disponible: Number(x.disponible) })))
    })
    return () => { vivo = false }
  }, [p.semi, p.itemCode, tarea.id, cargado?.actualizado])
  const elegir = p.semi && !aMano && hechos.length > 0

  // Sugerencias en línea: sin conexión se tipea a mano, igual que siempre.
  async function sugerir() {
    if (!supabase || sugeridos.length) return
    const { data } = await supabase.rpc('lotes_sugeridos', { p_item: p.itemCode })
    if (Array.isArray(data)) setSugeridos((data as { lote: string }[]).map((x) => x.lote))
  }

  const cambiar = (n: number, x: Partial<FilaLote>) => {
    setTocado(true); setError('')
    setFilas((f) => f.map((v, i) => (i === n ? { ...v, ...x } : v)))
  }

  async function guardar() {
    const r = leerFilas(filas, p.necesita)
    if (!r.ok) { setError(r.error); return }
    if (!r.lotes.length && !cargado?.lotes.length) { setError('Ingresá el número de lote.'); return }
    await guardarLotesConsumo({
      ...cargado,
      id: idLotesConsumo(tarea.id, p.itemCode), tareaId: tarea.id, itemCode: p.itemCode, lotes: r.lotes,
      cargadoPor: usuario?.nombre, actualizado: new Date().toISOString(),
    })
    setTocado(false); setError('')
  }

  // v3.04: mismo lote, de nuevo a SAP (se ajustó el stock allá).
  async function reintentar() {
    if (!cargado) return
    setReintentando(true); setError('')
    const e = await reintentarEmision(cargado.id)
    setReintentando(false)
    if (e) setError(`No se pudo reintentar: ${e}`)
  }

  if (cargado && loteCerrado(cargado)) {
    const txt = cargado.sapEstado === 'ok' ? `✓ Emitido en SAP${cargado.sapDocNum ? ` N° ${cargado.sapDocNum}` : ''}`
      : cargado.sapEstado === 'enviando' ? 'Enviando a SAP…' : cargado.sapEstado === 'descartado' ? 'Emisión descartada' : 'Verificar en SAP'
    return (
      <div style={{ borderTop: '1px solid var(--borde)', padding: '8px 0' }}>
        <strong>{p.nombre ?? p.itemCode}</strong> <span className={cargado.sapEstado === 'ok' ? 'prep-chip entregado' : 'prep-chip hoy'}>{txt}</span>
        <div className="meta">{cargado.lotes.map((l) => `Lote ${l.lote}: ${formatoCantidad(l.cantidad)} ${unidad}`).join(' · ')}</div>
      </div>
    )
  }

  const leido = leerFilas(filas, p.necesita)
  const total = leido.ok && leido.lotes.length ? totalLotes(leido.lotes) : null
  return (
    <div style={{ borderTop: '1px solid var(--borde)', padding: '8px 0' }}>
      <div>
        {cargado?.lotes.length && !tocado ? '✓ ' : ''}<strong>{p.nombre ?? p.itemCode}</strong>
        <span className="meta"> · {p.itemCode}{p.semi ? ' · semielaborado' : ''} · necesita {formatoCantidad(p.necesita)} {unidad}{cargado?.cargadoPor === CARGA_AUTOMATICA && !tocado ? ' · lote automático' : ''}</span>
      </div>
      {filas.map((f, n) => (
        <div key={n} style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' }}>
          {elegir ? (
            <select className="input" style={{ flex: 2, minWidth: 0 }} aria-label={`Lote de ${p.nombre ?? p.itemCode}`} value={f.lote}
              onChange={(e) => { if (e.target.value === OTRO) { setAMano(true); cambiar(n, { lote: '' }) } else cambiar(n, { lote: e.target.value }) }}>
              <option value="">Elegí la pieza…</option>
              {f.lote && !hechos.some((h) => h.lote === f.lote) && <option value={f.lote}>{f.lote}</option>}
              {hechos.map((h) => (
                <option key={h.lote} value={h.lote}>{h.lote} · quedan {formatoCantidad(h.disponible)}{h.nro_of ? ` · OF ${h.nro_of}` : ''}{h.en_sap ? '' : ' · todavía no entró a SAP'}</option>
              ))}
              <option value={OTRO}>Otro lote (escribirlo)…</option>
            </select>
          ) : <input className="input" style={{ flex: 2, minWidth: 0 }} aria-label={`Lote de ${p.nombre ?? p.itemCode}`} placeholder="N° de lote" value={f.lote} maxLength={MAX_LOTE}
            list={lista} autoCapitalize="characters" onFocus={() => void sugerir()} onChange={(e) => cambiar(n, { lote: e.target.value })} />}
          <input className="input" style={{ flex: 1, minWidth: 70 }} aria-label="Cantidad" inputMode="decimal" value={f.cantidad}
            placeholder={filas.length === 1 ? formatoCantidad(p.necesita) : 'Cantidad'} onChange={(e) => cambiar(n, { cantidad: e.target.value })} />
          <span className="meta">{unidad}</span>
          {filas.length > 1 && <button type="button" className="btn" aria-label="Quitar lote" onClick={() => { setTocado(true); setFilas((x) => x.filter((_, i) => i !== n)) }}>✕</button>}
        </div>
      ))}
      <datalist id={lista}>{sugeridos.map((s) => <option key={s} value={s} />)}</datalist>
      {cargado?.sapEstado === 'pendiente' && cargado.sapMensaje && !tocado && <div className="meta" style={{ marginTop: 4 }}>⏳ {cargado.sapMensaje}</div>}
      {cargado?.sapEstado === 'pendiente' && !cargado.sapMensaje && !tocado && <div className="meta" style={{ marginTop: 4 }}>⏳ En cola para SAP…</div>}
      {cargado?.sapEstado === 'error' && !tocado && (
        <>
          <div className="error-msg" style={{ textAlign: 'left' }}>SAP rechazó la emisión: {cargado.sapMensaje}</div>
          <button type="button" className="btn" style={{ marginTop: 6 }} disabled={reintentando} onClick={() => void reintentar()}
            title="Vuelve a mandarlo a SAP con el mismo lote">{reintentando ? 'Mandando…' : '↻ Reintentar con el mismo lote'}</button>
        </>
      )}
      {error && <div className="error-msg" style={{ textAlign: 'left' }}>{error}</div>}
      <div style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        {tocado && <button type="button" className="btn btn-primary" onClick={() => void guardar()}>Guardar lote</button>}
        <button type="button" className="btn-link" onClick={() => {
          setTocado(true)
          // Al partir en dos, la cantidad que estaba implícita se hace visible.
          setFilas((x) => [...(x.length === 1 && x[0].lote.trim() && !x[0].cantidad.trim() ? [{ ...x[0], cantidad: String(p.necesita).replace('.', ',') }] : x), { lote: '', cantidad: '' }])
        }}>+ otro lote</button>
        {total != null && Math.abs(total - p.necesita) > 0.001 && (
          <span className="meta">Total {formatoCantidad(total)} {unidad}: distinto de la receta. Se emite lo cargado.</span>
        )}
      </div>
    </div>
  )
}
