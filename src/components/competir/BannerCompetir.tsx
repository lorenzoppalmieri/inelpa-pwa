import { useState, type CSSProperties } from 'react'
import { calcularIndicador, fmtRatio, tonoRatio, RATIO_COMPETENCIA, RATIO_PARTIDA } from '../../lib/competir'
import { useIndicadorCompetir, mesActual } from './useIndicadorCompetir'

// ============================================================
// v2.77 — BANNER "¡MULTIPLIQUEMOS PARA PODER COMPETIR!"
//
// Va arriba de todas las vistas de colaboradores (ver App.tsx). En la tablet
// del operario arranca PLEGADO en una franja de una línea: no puede tapar los
// botones de Iniciar/Pausar ni el cronómetro. Se despliega con un toque y
// cada equipo recuerda si lo dejó abierto o cerrado.
//
// Los estilos van en línea a propósito: es un bloque autocontenido y así no
// depende de index.css (que cambia seguido entre ramas).
// Los emojis van como escapes \u{...}: el chequeo de tipos de este entorno
// saltea archivos .tsx con emojis literales.
// ============================================================

// v2.87: clave nueva para que arranque plegado también donde había quedado abierto.
const CLAVE_PLEGADO = 'inelpa.competir.plegado.v2'

const EJES: { ico: string; txt: string }[] = [
  { ico: '\u{1F91D}', txt: 'Trabajo en equipo' },
  { ico: '\u{1F4AA}', txt: 'Compromiso' },
  { ico: '\u{1F4C8}', txt: 'Mayor productividad' },
  { ico: '\u{1F3C6}', txt: 'Juntos logramos mejores resultados' },
]

const COLOR_TONO = { bajo: '#f87171', medio: '#fbbf24', meta: '#4ade80', sin: '#e2e8f0' } as const

const fondo: CSSProperties = {
  background: 'linear-gradient(135deg, #12346b 0%, #0a1c3a 100%)',
  border: '1px solid #2b5cab',
  borderLeft: '6px solid #f59e0b',
  borderRadius: 12,
  color: '#ffffff',
  marginBottom: 14,
}

function leerPlegado(porDefecto: boolean): boolean {
  try {
    const v = localStorage.getItem(CLAVE_PLEGADO)
    return v === null ? porDefecto : v === '1'
  } catch {
    return porDefecto
  }
}

const hhmmLocal = (iso: string) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
const fmtEntero = (n: number) => Math.round(n).toLocaleString('es-AR')

export default function BannerCompetir({ plegadoPorDefecto = false, sinPlegar = false }: {
  /** Arranca como franja de una línea (tablets de operario). */
  plegadoPorDefecto?: boolean
  /** Siempre abierto y sin botón de plegar (vista previa en Colaboradores). */
  sinPlegar?: boolean
}) {
  const { datos, sinConexion } = useIndicadorCompetir()
  const [plegado, setPlegado] = useState(() => (sinPlegar ? false : leerPlegado(plegadoPorDefecto)))

  // Sin datos nunca (SQL sin correr, o primer arranque sin red) o sin dotación
  // cargada: no se muestra nada antes que mostrar un número inventado.
  if (!datos || datos.dotacion <= 0) return null

  const ahora = new Date()
  // Si lo guardado es de otro mes, lo aprobado no sirve (el mes arranca de 0).
  const delMes = datos.mes === mesActual(ahora)
  const ind = calcularIndicador(delMes ? datos.aprobados : 0, datos.dotacion, ahora)
  const tono = tonoRatio(ind.ratioActual)
  const colorActual = COLOR_TONO[tono]
  const nombreMes = ahora.toLocaleDateString('es-AR', { month: 'long' })

  function alternar() {
    setPlegado((p) => {
      try { localStorage.setItem(CLAVE_PLEGADO, p ? '0' : '1') } catch { /* nada */ }
      return !p
    })
  }

  // ---------- Franja plegada: una línea, toda tocable ----------
  if (plegado) {
    return (
      <button
        type="button"
        onClick={alternar}
        aria-expanded={false}
        className="no-print"
        style={{
          ...fondo, width: '100%', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
          padding: '8px 14px', minHeight: 44, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left',
        }}
      >
        <strong style={{ color: '#fbbf24', letterSpacing: '.03em' }}>{'\u{1F3ED}'} ¡MULTIPLIQUEMOS PARA PODER COMPETIR!</strong>
        <span style={{ fontWeight: 800 }}>
          Este mes vamos <span style={{ color: colorActual, fontSize: '1.15rem' }}>{fmtRatio(ind.ratioActual)}</span>
        </span>
        <span style={{ opacity: 0.9 }}>· competencia <strong>1/{RATIO_COMPETENCIA}</strong></span>
        <span style={{ marginLeft: 'auto', opacity: 0.85, fontSize: '.85rem' }}>ver ▾</span>
      </button>
    )
  }

  // ---------- Bloque completo ----------
  const pct = (r: number) => `${Math.min(100, Math.max(0, (r / RATIO_COMPETENCIA) * 100))}%`
  const bloque = (titulo: string, valor: string, color: string, nota?: string) => (
    <div style={{ minWidth: 110, textAlign: 'center' }}>
      <div style={{ fontSize: '.72rem', letterSpacing: '.08em', textTransform: 'uppercase', color: '#cbd5e1', fontWeight: 700 }}>{titulo}</div>
      <div style={{ fontSize: '2.4rem', lineHeight: 1.05, fontWeight: 900, color }}>{valor}</div>
      {nota && <div style={{ fontSize: '.72rem', color: '#cbd5e1' }}>{nota}</div>}
    </div>
  )
  const flecha = <div aria-hidden="true" style={{ fontSize: '1.6rem', color: '#94a3b8', alignSelf: 'center' }}>→</div>

  return (
    <section className="no-print" style={{ ...fondo, padding: '12px 16px 14px' }} aria-label="Multipliquemos para poder competir">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
        <div style={{ fontWeight: 900, fontSize: '1.1rem', color: '#fbbf24', letterSpacing: '.03em' }}>
          {'\u{1F3ED}'} ¡MULTIPLIQUEMOS PARA PODER COMPETIR!
        </div>
        {!sinPlegar && (
          <button type="button" onClick={alternar} aria-expanded={true}
            style={{ marginLeft: 'auto', background: 'rgba(255,255,255,.1)', border: '1px solid rgba(255,255,255,.3)', color: '#fff', borderRadius: 8, padding: '4px 12px', minHeight: 34, cursor: 'pointer', fontFamily: 'inherit' }}>
            Ocultar ▴
          </button>
        )}
      </div>

      {/* Los tres números de la campaña */}
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', justifyContent: 'center', alignItems: 'flex-start' }}>
        {bloque('Partimos', `1/${RATIO_PARTIDA}`, '#e2e8f0')}
        {flecha}
        {bloque(`Este mes vamos`, fmtRatio(ind.ratioActual), colorActual, ind.ratioActual == null ? 'arrancando el mes' : 'proyectado al año')}
        {flecha}
        {bloque('Competencia', `1/${RATIO_COMPETENCIA}`, '#38bdf8')}
      </div>

      {/* Barra 0 -> 42, con la marca de la partida */}
      <div style={{ position: 'relative', height: 12, background: '#1e3a6b', borderRadius: 999, margin: '12px 0 4px', overflow: 'hidden' }}>
        <div style={{ width: pct(ind.ratioActual ?? 0), height: '100%', background: colorActual, borderRadius: 999, transition: 'width .4s' }} />
        <div title="Partida 1/18" style={{ position: 'absolute', top: 0, bottom: 0, left: pct(RATIO_PARTIDA), width: 2, background: '#ffffff' }} />
      </div>
      <div style={{ position: 'relative', height: 16, fontSize: '.7rem', color: '#cbd5e1' }}>
        <span style={{ position: 'absolute', left: 0 }}>0</span>
        <span style={{ position: 'absolute', left: pct(RATIO_PARTIDA), transform: 'translateX(-50%)' }}>{RATIO_PARTIDA} partida</span>
        <span style={{ position: 'absolute', right: 0 }}>{RATIO_COMPETENCIA} competencia</span>
      </div>

      {/* El dato concreto, en la misma escala de tiempo */}
      <div style={{ fontSize: '.92rem', color: '#e0ecff', marginTop: 6, lineHeight: 1.45 }}>
        En {nombreMes} llevamos <strong style={{ color: '#fff' }}>{fmtEntero(ind.aprobados)} transformadores aprobados</strong> por
        Laboratorio entre <strong style={{ color: '#fff' }}>{fmtEntero(ind.dotacion)} colaboradores</strong>.
        {' '}Al ritmo de la competencia, a esta altura del mes serían <strong style={{ color: '#38bdf8' }}>{fmtEntero(ind.metaALaFecha)}</strong>
        {' '}y en todo el mes <strong style={{ color: '#38bdf8' }}>{fmtEntero(ind.metaMes)}</strong>.
      </div>

      {/* El mensaje */}
      <div style={{ marginTop: 10, padding: '10px 12px', background: 'rgba(245,158,11,.14)', borderRadius: 10, fontSize: '1.05rem', fontWeight: 800, lineHeight: 1.35 }}>
        “Es el número que está produciendo la competencia. Lo podemos lograr <span style={{ color: '#fbbf24' }}>ENTRE TODOS</span>.”
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
        {EJES.map((e) => (
          <span key={e.txt} style={{ background: 'rgba(255,255,255,.1)', border: '1px solid rgba(255,255,255,.28)', borderRadius: 999, padding: '5px 12px', fontSize: '.82rem', fontWeight: 700 }}>
            {e.ico} {e.txt}
          </span>
        ))}
      </div>

      <div style={{ fontSize: '.7rem', color: '#a9bfe0', marginTop: 8 }}>
        1/{RATIO_COMPETENCIA} = cada colaborador, {RATIO_COMPETENCIA} transformadores al año. Nuestro número proyecta el ritmo del mes al año (por día hábil).
        {' · '}{sinConexion ? `Sin conexión: datos de las ${hhmmLocal(datos.traidoEn)}` : `Actualizado ${hhmmLocal(datos.traidoEn)}`}
      </div>
    </section>
  )
}
