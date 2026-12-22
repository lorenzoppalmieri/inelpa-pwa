import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import type { Tarea } from '../../types'
import { calcularOEE, eficienciaPorOperario, filtrarPorRango, pct, type VentanaKPI } from '../../lib/kpi'
import { tendenciaKpi, pasoPara } from '../../lib/tendenciaKpi'
import { fmtDur } from '../../lib/time'
import { Anillo, Barras, Bloque, Tendencia, colorKpi } from '../ui/Graficos'
import ParetoDemoras from './ParetoDemoras'
import EstimadoVsRealizado from './EstimadoVsRealizado'
import DetalleTareas from './DetalleTareas'
import TiemposPorSemi from './TiemposPorSemi'
import DiagnosticoTiempos from './DiagnosticoTiempos'

const PASO_TXT = { dia: 'por día', semana: 'por semana', mes: 'por mes' } as const

/** Bloque cerrado que se abre al tocarlo; al imprimir se abre solo. */
function Plegable({ titulo, children }: { titulo: string; children: ReactNode }) {
  const [abierto, setAbierto] = useState(false)
  useEffect(() => {
    // flushSync: el navegador saca la foto apenas vuelve de este aviso.
    const abrir = () => flushSync(() => setAbierto(true))
    window.addEventListener('beforeprint', abrir)
    return () => window.removeEventListener('beforeprint', abrir)
  }, [])
  return (
    <section className="card graf-bloque">
      <button type="button" className="graf-plegable" aria-expanded={abierto} onClick={() => setAbierto((v) => !v)}>
        <span>{titulo}</span><span aria-hidden="true">{abierto ? '▴' : '▾'}</span>
      </button>
      {abierto && children}
    </section>
  )
}

export default function KpiPanel({ tareas, nombreOperario, nombreMaquina, huecos, ventana, soloLectura = false }: {
  tareas: Tarea[]
  nombreOperario: (id: string) => string
  nombreMaquina: (id: string) => string
  /**
   * v2.03 — tiempo muerto por tarea. Llega ya calculado desde DashboardView,
   * que es el único que tiene TODAS las tareas de la planta; acá `tareas` viene
   * filtrada por sector y período y no serviría para calcularlo.
   */
  huecos?: Map<string, number>
  /**
   * v2.35 — período elegido. Con él, cada indicador cuenta solo los minutos que
   * transcurrieron DENTRO del período: demoras y tiempos se recortan en el borde
   * y el estándar de las tareas que cruzan se prorratea. Ver `metricasTareaEnVentana`.
   */
  ventana?: VentanaKPI
  /** v2.41 — Diseño: el detalle se ve completo pero sin crear ni descartar NC. */
  soloLectura?: boolean
}) {
  const oee = calcularOEE(tareas, ventana)
  const efic = [...eficienciaPorOperario(tareas, ventana).values()].sort((a, b) => b.eficiencia - a.eficiencia)
  // "Tiempos por semielaborado" es la duración de PIEZAS ENTERAS: un pedazo de
  // bobina no sirve para una mediana. Va con las terminadas dentro del período
  // (regla de v2.22), no con el solapamiento que usa el resto.
  const piezasDelPeriodo = ventana ? filtrarPorRango(tareas, ventana.desde, ventana.hasta) : tareas

  const tendencia = useMemo(() => (ventana ? tendenciaKpi(tareas, ventana) : []), [tareas, ventana])
  const sinDatos = !tareas.some((t) => t.estado === 'finalizada')

  return (
    <div>
      {/* v2.87: primero los gráficos (cómo venimos y dónde se pierde el tiempo);
          las tablas siguen estando, a un toque. Las cuentas son las de siempre. */}
      <Bloque titulo="OEE de planta (sobre tareas finalizadas)">
        <div className="graf-anillos">
          <Anillo label="OEE global" valor={oee.oee} destacado vacio={sinDatos} />
          <Anillo label="Disponibilidad" valor={oee.disponibilidad} vacio={sinDatos} />
          <Anillo label="Rendimiento" valor={oee.rendimiento} vacio={sinDatos} />
          <Anillo label="Calidad" valor={oee.calidad} vacio={sinDatos} />
        </div>
      </Bloque>

      {/* Con un solo punto no hay evolución que mirar. */}
      {ventana && tendencia.length > 1 && (
        <Bloque titulo={`Evolución ${PASO_TXT[pasoPara(ventana)]}`}>
          <Tendencia nombreLinea="OEE" nombreBarra="Tareas terminadas"
            puntos={tendencia.map((p) => ({ label: p.label, linea: p.oee, barra: p.terminadas }))} />
        </Bloque>
      )}

      <Bloque titulo="Dónde se pierde el tiempo (Pareto de demoras)">
        <ParetoDemoras tareas={tareas} ventana={ventana} />
      </Bloque>

      {/* v2.87: "Neto vs estándar por modelo" era este mismo gráfico con el botón
          "Por modelo" apretado; se dejó uno solo. */}
      <Bloque titulo="Tiempo estimado vs realizado">
        <EstimadoVsRealizado tareas={tareas} nombreMaquina={nombreMaquina} huecos={huecos} ventana={ventana} />
      </Bloque>

      {/* v2.14: cuánto tarda realmente cada pieza ("¿con qué tiempo cargo esta bobina?"). */}
      <Bloque titulo="Tiempos reales por semielaborado">
        <TiemposPorSemi tareas={piezasDelPeriodo} />
      </Bloque>

      <Bloque titulo="Eficiencia por colaborador (activo vs parada)">
        {efic.length === 0 ? <div className="empty">Sin datos.</div> : (
          <Barras filas={efic.map((e) => ({
            id: e.operarioId, label: nombreOperario(e.operarioId), sub: `parada ${fmtDur(e.parada)}`,
            valor: e.eficiencia, color: colorKpi(e.eficiencia), texto: pct(e.eficiencia),
          }))} />
        )}
      </Bloque>

      {/* v1.16: detalle por tarea con las 5 métricas canónicas, más el diagnóstico
          (v1.68). Sirve para auditar una tarea puntual: arranca cerrado. */}
      <Plegable titulo="Detalle por tarea (tabla completa, diagnóstico y no conformidades)">
        <DiagnosticoTiempos tareas={tareas} nombreOperario={nombreOperario} />
        <DetalleTareas tareas={tareas} nombreOperario={nombreOperario} nombreMaquina={nombreMaquina} huecos={huecos} ventana={ventana} soloLectura={soloLectura} />
      </Plegable>
    </div>
  )
}
