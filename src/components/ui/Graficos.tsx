import { useEffect, useRef, useState, type ReactNode } from 'react'

// ============================================================
// v2.87 — GRÁFICOS DE LA APP (SVG a mano, sin librerías: el proyecto no suma
// dependencias y así funcionan sin conexión y se imprimen bien).
//
// Colores con significado fijo: verde = bien, naranja = atención, rojo =
// problema, azul = dato neutro. Todos muestran también el número: el color
// nunca es la única pista.
// ============================================================

export function colorKpi(v: number): string {
  if (v >= 0.85) return 'var(--estado-fin)'
  if (v >= 0.6) return 'var(--naranja)'
  return 'var(--rojo-texto)'
}
const p0 = (v: number) => `${Math.round(v * 100)}%`

/** Ancho real del contenedor: así las letras no se achican en el celular. */
function useAncho() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((e) => setW(Math.floor(e[0].contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { ref, w }
}

export function Bloque({ titulo, ayuda, children }: { titulo: string; ayuda?: ReactNode; children: ReactNode }) {
  return (
    <section className="card graf-bloque">
      <h3>{titulo}</h3>
      {ayuda}
      {children}
    </section>
  )
}

/** Porcentaje en anillo. */
export function Anillo({ label, valor, detalle, destacado = false, vacio = false, color }: {
  label: string; valor: number; detalle?: string; destacado?: boolean; vacio?: boolean
  /** Si la pantalla ya tiene sus propios umbrales, manda ese color. */
  color?: string
}) {
  const r = 42, c = 2 * Math.PI * r
  const v = Math.max(0, Math.min(1, valor))
  return (
    <div className={'graf-anillo' + (destacado ? ' destacado' : '')}>
      <svg viewBox="0 0 100 100" role="img" aria-label={`${label}: ${vacio ? 'sin datos' : p0(valor)}`}>
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--borde)" strokeWidth="10" />
        {!vacio && v > 0 && <circle cx="50" cy="50" r={r} fill="none" stroke={color ?? colorKpi(v)} strokeWidth="10" strokeLinecap="round"
          strokeDasharray={`${v * c} ${c}`} transform="rotate(-90 50 50)" />}
        <text x="50" y="51" textAnchor="middle" dominantBaseline="middle" fontSize="23" fontWeight="800" fill="var(--texto)">{vacio ? '—' : p0(valor)}</text>
      </svg>
      <div className="graf-anillo-lbl">{label}</div>
      {detalle && <div className="meta">{detalle}</div>}
    </div>
  )
}

export interface PuntoTendencia { label: string; linea: number | null; barra: number }

/** Línea (0 a 100%) sobre barras de cantidad. */
export function Tendencia({ puntos, nombreLinea, nombreBarra }: { puntos: PuntoTendencia[]; nombreLinea: string; nombreBarra: string }) {
  const { ref, w } = useAncho()
  const H = 230, izq = 48, der = 8, arr = 20, aba = 26
  const n = puntos.length
  const paso = n ? (w - izq - der) / n : 0
  const alto = H - arr - aba
  const x = (i: number) => izq + paso * (i + 0.5)
  const y = (v: number) => arr + alto * (1 - Math.max(0, Math.min(1, v)))
  const maxB = Math.max(1, ...puntos.map((p) => p.barra))
  const cada = Math.max(1, Math.ceil(46 / Math.max(1, paso)))
  // La línea se corta donde no hay dato: no se inventa el tramo.
  let d = '', abierta = false
  puntos.forEach((p, i) => {
    if (p.linea === null) { abierta = false; return }
    d += `${abierta ? 'L' : 'M'}${x(i)} ${y(p.linea)}`; abierta = true
  })
  return (
    <div ref={ref}>
      <div className="graf-leyenda">
        <span><i style={{ background: 'var(--azul-texto)' }} />{nombreLinea}</span>
        <span><i style={{ background: 'var(--barra-neutra)' }} />{nombreBarra}</span>
      </div>
      {w > 0 && (
        <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={`${nombreLinea}: ${puntos.map((p) => `${p.label} ${p.linea === null ? 'sin datos' : p0(p.linea)}, ${p.barra} ${nombreBarra.toLowerCase()}`).join('; ')}`}>
          {[0, 0.5, 1].map((g) => (
            <g key={g}>
              <line x1={izq} x2={w - der} y1={y(g)} y2={y(g)} stroke="var(--borde)" strokeDasharray={g ? '3 4' : undefined} />
              <text x={izq - 6} y={y(g)} textAnchor="end" dominantBaseline="middle" fontSize="13" fill="var(--texto-tenue)">{p0(g)}</text>
            </g>
          ))}
          {puntos.map((p, i) => {
            const bh = (p.barra / maxB) * alto * 0.55, bw = Math.min(38, paso * 0.6)
            return (
              <g key={p.label + i}>
                <title>{`${p.label} · ${nombreLinea} ${p.linea === null ? 'sin datos' : p0(p.linea)} · ${p.barra} ${nombreBarra.toLowerCase()}`}</title>
                <rect x={x(i) - paso / 2} y={arr} width={paso} height={alto} fill="transparent" />
                <rect x={x(i) - bw / 2} y={arr + alto - bh} width={bw} height={bh} rx="3" fill="var(--barra-neutra)" />
                {p.barra > 0 && bw >= 16 && bh >= 17 && <text x={x(i)} y={arr + alto - 5} textAnchor="middle" fontSize="13" fill="var(--texto)">{p.barra}</text>}
                {i % cada === 0 && <text x={x(i)} y={H - 7} textAnchor="middle" fontSize="13" fill="var(--texto-tenue)">{p.label}</text>}
              </g>
            )
          })}
          <path d={d} fill="none" stroke="var(--azul-texto)" strokeWidth="3" strokeLinejoin="round" pointerEvents="none" />
          {puntos.map((p, i) => p.linea !== null && (
            <g key={i} pointerEvents="none">
              <circle cx={x(i)} cy={y(p.linea)} r="4.5" fill="var(--azul-texto)" />
              {paso >= 40 && <text x={x(i)} y={y(p.linea) - 9} textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--texto)"
                stroke="var(--panel)" strokeWidth="4" paintOrder="stroke">{p0(p.linea)}</text>}
            </g>
          ))}
        </svg>
      )}
    </div>
  )
}

export interface ItemPareto { id: string; label: string; valor: number; pct: number; texto: string; detalle?: string }

/**
 * Pareto: columnas de mayor a menor (la más alta es la causa que más tiempo se
 * llevó) + línea de % acumulado sobre el total. En el celular, barras.
 * Muestra las `max` principales; "Ver todas" lista el resto: no se pierde ninguna.
 */
export function Pareto({ items, max = 8 }: { items: ItemPareto[]; max?: number }) {
  const { ref, w } = useAncho()
  const [todas, setTodas] = useState(false)
  const lista = items.slice(0, max)
  const mayor = Math.max(1, ...items.map((i) => i.valor))
  const resto = items.slice(max)
  const barras = (l: ItemPareto[]) => (
    <Barras tope={l.length} filas={l.map((i) => ({ id: i.id, label: i.label, sub: i.detalle, valor: i.valor / mayor, texto: `${i.texto} · ${p0(i.pct)}`, color: 'var(--naranja)' }))} />
  )
  const pie = resto.length > 0 && (
    <button type="button" className="btn-chico" onClick={() => setTodas((v) => !v)}>
      {todas ? 'Ver las principales' : `Ver las ${items.length} causas (faltan ${resto.length}: ${p0(resto.reduce((s, i) => s + i.pct, 0))} del tiempo)`}
    </button>
  )
  if (todas || (w > 0 && w < 560)) return <div ref={ref}>{barras(todas ? items : lista)}{pie}</div>
  const H = 230, der = 48, izq = 8, arr = 22, alto = H - arr - 6
  const paso = (w - izq - der) / Math.max(1, lista.length)
  const x = (i: number) => izq + paso * (i + 0.5)
  const y = (v: number) => arr + alto * (1 - v)
  let ac = 0
  const acum = lista.map((i) => (ac += i.pct))
  return (
    <div ref={ref}>
      <div className="graf-leyenda">
        <span><i style={{ background: 'var(--naranja)' }} />Tiempo perdido</span>
        <span><i style={{ background: 'var(--azul-texto)' }} />% acumulado</span>
      </div>
      {w > 0 && (
        <>
          <svg width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img" aria-label={`Pareto: ${lista.map((i) => `${i.label} ${p0(i.pct)}`).join('; ')}`}>
            {[0, 0.5, 1].map((g) => (
              <g key={g}>
                <line x1={izq} x2={w - der} y1={y(g)} y2={y(g)} stroke="var(--borde)" strokeDasharray={g ? '3 4' : undefined} />
                <text x={w - der + 6} y={y(g)} dominantBaseline="middle" fontSize="13" fill="var(--texto-tenue)">{p0(g)}</text>
              </g>
            ))}
            {lista.map((i, k) => {
              const bw = Math.min(64, paso * 0.66), h = (i.valor / mayor) * alto * 0.85
              return (
                <g key={i.id}>
                  <title>{`${i.label} · ${i.texto || ''} ${p0(i.pct)}${i.detalle ? ` · ${i.detalle}` : ''}`}</title>
                  <rect x={x(k) - bw / 2} y={y(0) - h} width={bw} height={h} rx="4" fill="var(--naranja)" />
                </g>
              )
            })}
            <polyline points={acum.map((a, k) => `${x(k)},${y(Math.min(1, a))}`).join(' ')} fill="none" stroke="var(--azul-texto)" strokeWidth="2.5" />
            {acum.map((a, k) => <circle key={k} cx={x(k)} cy={y(Math.min(1, a))} r="4" fill="var(--azul-texto)" />)}
          </svg>
          <div className="graf-pareto-pie" style={{ gridTemplateColumns: `repeat(${lista.length}, 1fr)`, paddingLeft: izq, paddingRight: der }}>
            {lista.map((i) => <div key={i.id} title={i.detalle}><strong>{p0(i.pct)}</strong><span>{i.label}</span>{i.texto && <em>{i.texto}</em>}</div>)}
          </div>
        </>
      )}
      {pie}
    </div>
  )
}

export interface FilaBarra {
  id: string
  label: ReactNode
  sub?: ReactNode
  /** 0 a 1, contra la escala del gráfico. */
  valor: number
  /** Raya de referencia (objetivo, estándar), 0 a 1. */
  marca?: number
  color: string
  texto: string
  titulo?: string
}

/** Barras horizontales, con raya de objetivo opcional. Corta en `tope`. */
export function Barras({ filas, tope = 10 }: { filas: FilaBarra[]; tope?: number }) {
  const [todas, setTodas] = useState(false)
  const lista = todas ? filas : filas.slice(0, tope)
  return (
    <div>
      {lista.map((f) => (
        <div className="graf-fila" key={f.id} title={f.titulo}>
          <div className="graf-fila-lbl">{f.label}{f.sub && <span className="meta">{f.sub}</span>}</div>
          <div className="graf-pista">
            <div style={{ width: `${Math.max(1, Math.min(100, f.valor * 100))}%`, background: f.color }} />
            {f.marca !== undefined && <i style={{ left: `${Math.min(100, f.marca * 100)}%` }} />}
          </div>
          <div className="graf-fila-val">{f.texto}</div>
        </div>
      ))}
      {filas.length > tope && (
        <button type="button" className="btn-chico" onClick={() => setTodas((v) => !v)}>
          {todas ? 'Ver menos' : `Ver los ${filas.length}`}
        </button>
      )}
    </div>
  )
}

/** Alterna entre el gráfico y la tabla completa. */
export function GraficoOTabla({ grafico, tabla }: { grafico: ReactNode; tabla: ReactNode }) {
  const [ver, setVer] = useState<'g' | 't'>('g')
  return (
    <>
      <div className="seg graf-seg no-print">
        <button type="button" className={'seg-btn' + (ver === 'g' ? ' on' : '')} onClick={() => setVer('g')}>Gráfico</button>
        <button type="button" className={'seg-btn' + (ver === 't' ? ' on' : '')} onClick={() => setVer('t')}>Tabla</button>
      </div>
      {ver === 'g' ? grafico : tabla}
    </>
  )
}
