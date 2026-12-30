import { useEffect, useMemo, useRef, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { useAuth } from '../../auth/AuthContext'
import { esResponsableLogistica, esSuperAdmin } from '../../auth/roles'
import type { TareaLogistica, PrioridadLog, PlantillaRecurrente } from '../../types'
import { useRosterLogistica } from '../../logistica/useRosterLogistica'
import { rosterConSeleccion } from '../../logistica/personal'
import { PRIORIDADES_LOG, RESPONSABLES_LOGISTICA, MOTIVOS_BLOQUEO_LOG, responsablesDe, MOTIVO_REAPERTURA_LOG, vecesReabierta } from '../../types'
import { guardarTareaLogistica, eliminarTareaLogistica, guardarPlantilla } from '../../sync/syncEngine'
import { fmtDur, fechaCorta, hhmm } from '../../lib/time'
import { minutosLaboralesLogistica } from '../../lib/calendario'
import { minutosActivosLog, minutosPausaLog, minutosEsperaLog } from '../../lib/tiemposLogistica'
import { instanciasAGenerar } from '../../lib/recurrencia'
import { PERIODOS_HISTORIAL, rangoReporte, enRango, type PeriodoReporte } from '../../lib/periodoReporte'
import PlantillasRecurrentes, { SelectorDias } from './PlantillasRecurrentes'

const ORDEN_PRIO: Record<PrioridadLog, number> = { alta: 0, media: 1, baja: 2 }
const PRIO_LABEL: Record<PrioridadLog, string> = { alta: 'ALTA', media: 'MEDIA', baja: 'BAJA' }

// v1.42: barra de filtros del listado (mismo criterio que el Planificador General).
type EstadoLog = TareaLogistica['estado']
const ESTADOS_LOG: { id: 'todos' | EstadoLog; label: string }[] = [
  { id: 'todos', label: 'Todos los estados' },
  { id: 'pendiente', label: 'Pendiente' },
  { id: 'en_curso', label: 'En proceso' },
  { id: 'pausada', label: 'Pausada' },
  { id: 'bloqueada', label: 'Bloqueada' },
  { id: 'finalizada', label: 'Finalizada' },
]
// Fecha de referencia de la tarea: día programado si lo tiene, si no la fecha de creación.
// Se devuelve como 'YYYY-MM-DD' local para comparar contra el date picker sin líos de huso.
function fechaRefLog(t: TareaLogistica): string {
  if (t.fechaProgramada) return t.fechaProgramada
  return new Date(t.creada).toLocaleDateString('en-CA')
}
// v1.43: cuántas finalizadas se pintan de una. El historial llega a cientos de
// tarjetas y renderizarlas todas hace inusable el scroll en la tablet.
const PAGINA_FIN = 20

// Fecha de hoy en formato 'YYYY-MM-DD' (hora local de la tablet).
function hoyLocal(): string { return new Date().toLocaleDateString('en-CA') }
// 'YYYY-MM-DD' -> 'DD/MM/AAAA' para mostrar.
function fmtFechaProg(iso?: string): string {
  if (!iso) return ''
  const [y, m, d] = iso.split('-')
  return `${d}/${m}/${y}`
}

// Textarea que crece hacia abajo a medida que se escribe (para ver todo el texto).
function AutoTextarea({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    const el = ref.current
    if (el) { el.style.height = 'auto'; el.style.height = `${el.scrollHeight}px` }
  }, [value])
  return (
    <textarea
      ref={ref}
      className="input"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      rows={2}
      style={{ width: '100%', resize: 'none', overflow: 'hidden', minHeight: 46, fontFamily: 'inherit', lineHeight: 1.4 }}
    />
  )
}

// Selector de uno o varios colaboradores (chips que se marcan/desmarcan).
function SelectorResponsables({ seleccion, onChange, roster = RESPONSABLES_LOGISTICA }: { seleccion: string[]; onChange: (v: string[]) => void; roster?: string[] }) {
  const toggle = (r: string) => onChange(seleccion.includes(r) ? seleccion.filter((x) => x !== r) : [...seleccion, r])
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
      {/* v2.71: alguien de baja que sigue asignado aparece marcado, para poder sacarlo. */}
      {rosterConSeleccion(roster, seleccion).map(({ nombre: r, deBaja }) => {
        const on = seleccion.includes(r)
        return (
          <button
            type="button" key={r} onClick={() => toggle(r)}
            title={deBaja ? 'Ya no es del equipo: tocá para sacarlo' : undefined}
            style={{
              padding: '6px 14px', borderRadius: 999, cursor: 'pointer', fontSize: '.85rem',
              border: '1px solid ' + (deBaja ? 'var(--rojo)' : on ? 'var(--azul-claro)' : 'var(--borde)'),
              background: deBaja ? 'var(--rojo)' : on ? 'var(--azul-claro)' : 'transparent',
              color: on ? '#fff' : 'var(--texto)', fontWeight: on ? 700 : 500,
            }}
          >{on ? '✓ ' : ''}{r}{deBaja ? ' (de baja)' : ''}</button>
        )
      })}
    </div>
  )
}

export default function LogisticaTareas({
  origen = 'logistica',
  roster: rosterProp,
  esEncargado,
  tituloAlta = 'Nueva tarea logística',
}: {
  origen?: 'logistica' | 'despacho'
  roster?: string[]
  esEncargado?: boolean            // si se pasa, define quién crea/borra; si no, se infiere Giuliano
  tituloAlta?: string
} = {}) {
  const { usuario } = useAuth()
  // v2.71: el equipo de logística sale de la tabla que edita Lorenzo. Despacho
  // sigue pasando su lista fija por props.
  const { activos: equipoLog } = useRosterLogistica()
  const roster = rosterProp ?? equipoLog
  // "Encargado" = quien puede crear/editar/borrar (Giuliano en logística, Melany en
  // despacho). v1.43: el super admin (Gerencia) siempre tiene esos permisos.
  const esGiuliano = esSuperAdmin(usuario) || (esEncargado ?? esResponsableLogistica(usuario?.usuario))
  // Solo las tareas del sector correspondiente (logística vs despacho).
  // OJO: useLiveQuery devuelve undefined hasta que Dexie resuelve. Guardamos el
  // valor CRUDO para poder distinguir "todavía no cargó" de "no hay tareas".
  const todasRaw = useLiveQuery(() => db.tareasLogistica.toArray(), [])
  const todas = useMemo(() => todasRaw ?? [], [todasRaw])
  const tareas = useMemo(() => todas.filter((t) => (t.origen ?? 'logistica') === origen), [todas, origen])

  // v1.39: plantillas recurrentes de este sector + generación perezosa de la
  // instancia del día (anti-spam: solo hoy, una a la vez). Ver lib/recurrencia.ts.
  const plantillasRaw = useLiveQuery(() => db.plantillasRecurrentes.toArray(), [])
  const plantillasTodas = useMemo(() => plantillasRaw ?? [], [plantillasRaw])
  const misPlantillas = useMemo(
    () => plantillasTodas.filter((p) => (p.origen ?? 'logistica') === origen),
    [plantillasTodas, origen],
  )
  // v1.42: generación de instancias con candado anti-respawn.
  // 1) No corre hasta que AMBAS consultas resolvieron. Antes corría con la lista
  //    vacía del primer render y el put pisaba la instancia ya finalizada,
  //    devolviéndola a 'pendiente' (ese era el "bucle" reportado).
  // 2) Antes de escribir, relee la tarea por id: si ya existe, NO la toca.
  // 3) v1.74: NO se toca la plantilla al generar. Antes se le escribía
  //    `ultimaGeneracion`, lo que disparaba un upsert por cada generación.
  const generando = useRef(false)
  useEffect(() => {
    if (todasRaw === undefined || plantillasRaw === undefined) return   // datos aún no cargados
    if (generando.current) return                                        // evita reentradas
    const nuevas = instanciasAGenerar(misPlantillas, todas)
    if (nuevas.length === 0) return
    generando.current = true
    void (async () => {
      try {
        for (const t of nuevas) {
          // Candado final contra la carrera: si la instancia del día ya está en
          // la base (finalizada o no), no se sobrescribe nunca.
          const yaExiste = await db.tareasLogistica.get(t.id)
          if (yaExiste) continue
          await guardarTareaLogistica(t)
        }
      } finally {
        generando.current = false
      }
    })()
  }, [misPlantillas, todas, todasRaw, plantillasRaw])

  // v1.42/v1.43: filtros del listado (NO afectan al formulario de alta de arriba).
  // El PERÍODO aplica SOLO a Finalizadas: pendientes y en curso se ven siempre
  // completas, así una tarea vieja sin cerrar nunca queda escondida.
  const [filtroPeriodo, setFiltroPeriodo] = useState<PeriodoReporte>('mes_actual')
  const [filtroEstado, setFiltroEstado] = useState<'todos' | EstadoLog>('todos')
  const [filtroFecha, setFiltroFecha] = useState('')   // 'YYYY-MM-DD'; si hay fecha, pisa al período
  const [buscar, setBuscar] = useState('')             // texto libre sobre el historial
  const [tope, setTope] = useState(PAGINA_FIN)         // paginación de Finalizadas

  // Vista "Tareas Repetitivas" (panel de gestión) vs. tablero normal.
  const [verRepetitivas, setVerRepetitivas] = useState(false)
  // Modal "Repetir" (crear plantilla a partir de una tarea existente).
  const [repitiendo, setRepitiendo] = useState<TareaLogistica | null>(null)
  const [repDias, setRepDias] = useState<number[]>([])
  function repetir(t: TareaLogistica) { setRepitiendo(t); setRepDias([]) }
  async function confirmarRepetir() {
    if (!repitiendo || repDias.length === 0) return
    const p: PlantillaRecurrente = {
      id: crypto.randomUUID(),
      origen,
      titulo: repitiendo.titulo,
      detalle: repitiendo.detalle,
      responsables: responsablesDe(repitiendo).length ? responsablesDe(repitiendo) : undefined,
      prioridad: repitiendo.prioridad,
      estimadoMin: repitiendo.estimadoMin,
      dias: repDias,
      activa: true,
      // v1.74: la tarea desde la que se creó la recurrencia YA cubre el día de hoy,
      // así que se saltea hoy para que la primera instancia automática caiga en la
      // próxima fecha que corresponda. Se usa `salteos` —columna que existe desde
      // v1.39— y no una columna nueva: si la migración no corrió, el upsert de la
      // plantilla falla y la recurrencia se pierde sin avisar.
      salteos: [hoyLocal()],
      creada: new Date().toISOString(),
      creadaPor: usuario?.usuario,
    }
    await guardarPlantilla(p)
    setRepitiendo(null); setRepDias([])
  }

  const [ahora, setAhora] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setAhora(Date.now()), 30000); return () => clearInterval(id) }, [])
  const ahoraISO = new Date(ahora).toISOString()

  // Formulario de alta (solo Giuliano).
  const [titulo, setTitulo] = useState('')
  const [detalle, setDetalle] = useState('')
  const [responsables, setResponsables] = useState<string[]>([])
  const [prioridad, setPrioridad] = useState<PrioridadLog>('media')
  const [fechaProg, setFechaProg] = useState<string>(hoyLocal)
  const [estimado, setEstimado] = useState<string>('')
  const [msg, setMsg] = useState('')

  // Edición de una tarea ya creada (solo Giuliano).
  const [editando, setEditando] = useState<TareaLogistica | null>(null)
  const [eTitulo, setETitulo] = useState('')
  const [eDetalle, setEDetalle] = useState('')
  const [eResponsables, setEResponsables] = useState<string[]>([])
  const [ePrioridad, setEPrioridad] = useState<PrioridadLog>('media')
  const [eFechaProg, setEFechaProg] = useState<string>('')
  const [eEstimado, setEEstimado] = useState<string>('')

  // Fase 2: bloqueo, reasignación rápida y confirmación de cierre.
  const [bloqueando, setBloqueando] = useState<TareaLogistica | null>(null)
  const [motivoBloq, setMotivoBloq] = useState<string>(MOTIVOS_BLOQUEO_LOG[0])
  const [reasignando, setReasignando] = useState<TareaLogistica | null>(null)
  const [reasignaResp, setReasignaResp] = useState<string[]>([])
  const [cerrando, setCerrando] = useState<TareaLogistica | null>(null)
  const [notaCierre, setNotaCierre] = useState<string>('')

  function abrirEdicion(t: TareaLogistica) {
    setEditando(t)
    setETitulo(t.titulo)
    setEDetalle(t.detalle ?? '')
    setEResponsables(responsablesDe(t))
    setEPrioridad(t.prioridad)
    setEFechaProg(t.fechaProgramada ?? hoyLocal())
    setEEstimado(t.estimadoMin ? String(t.estimadoMin) : '')
  }
  async function guardarEdicion() {
    if (!editando) return
    if (!eTitulo.trim()) return
    await guardarTareaLogistica({
      ...editando,
      titulo: eTitulo.trim(),
      detalle: eDetalle.trim() || undefined,
      responsable: eResponsables.join(', '),
      responsables: eResponsables,
      prioridad: ePrioridad,
      fechaProgramada: eFechaProg || hoyLocal(),
      estimadoMin: Number(eEstimado) > 0 ? Number(eEstimado) : undefined,
    })
    setEditando(null)
  }

  async function crear() {
    if (!titulo.trim()) { setMsg('Completá el título de la tarea.'); return }
    const t: TareaLogistica = {
      id: crypto.randomUUID(),
      origen,
      titulo: titulo.trim(),
      detalle: detalle.trim() || undefined,
      responsable: responsables.join(', '),   // '' si queda sin asignar
      responsables,
      prioridad,
      fechaProgramada: fechaProg || hoyLocal(),
      estimadoMin: Number(estimado) > 0 ? Number(estimado) : undefined,
      estado: 'pendiente',
      creada: new Date().toISOString(),
      creadaPor: usuario?.usuario,
    }
    await guardarTareaLogistica(t)
    setTitulo(''); setDetalle(''); setResponsables([]); setPrioridad('media'); setFechaProg(hoyLocal()); setEstimado('')
    setMsg(responsables.length ? `Tarea creada y asignada a ${t.responsable}.` : 'Tarea creada sin asignar — la puede tomar cualquiera.')
  }

  // Tomar una tarea SIN asignar: se pide el nombre de quien la toma.
  const [tomando, setTomando] = useState<TareaLogistica | null>(null)
  const [quienToma, setQuienToma] = useState<string[]>([])

  // ¿La tarea ya se puede empezar hoy? (sin fecha = disponible siempre).
  function disponibleHoy(t: TareaLogistica): boolean {
    return !t.fechaProgramada || t.fechaProgramada <= hoyLocal()
  }

  async function iniciar(t: TareaLogistica) {
    if (!disponibleHoy(t)) return // bloqueo: aún no llegó el día programado
    // Si no tiene responsable, primero pedimos quién la toma.
    if (responsablesDe(t).length === 0) { setTomando(t); setQuienToma([]); return }
    await guardarTareaLogistica({ ...t, estado: 'en_curso', iniciada: new Date().toISOString(), iniciadaPor: usuario?.usuario })
  }
  async function confirmarTomar() {
    if (!tomando || quienToma.length === 0) return
    await guardarTareaLogistica({
      ...tomando,
      responsable: quienToma.join(', '),
      responsables: quienToma,
      estado: 'en_curso',
      iniciada: new Date().toISOString(),
      iniciadaPor: usuario?.usuario,
    })
    setTomando(null); setQuienToma([])
  }
  async function pausar(t: TareaLogistica) {
    await guardarTareaLogistica({ ...t, estado: 'pausada', pausadaEn: new Date().toISOString() })
  }
  // Cierra el último bloqueo abierto del historial (le pone fin = ahora).
  function cerrarBloqueoAbierto(bloqueos: TareaLogistica['bloqueos'], finISO: string): TareaLogistica['bloqueos'] {
    if (!bloqueos?.length) return bloqueos
    return bloqueos.map((b, i) => (i === bloqueos.length - 1 && !b.fin) ? { ...b, fin: finISO } : b)
  }

  async function reanudar(t: TareaLogistica) {
    // Cierra la pausa/bloqueo vigente y lo acumula. Cierra el bloqueo en el historial.
    const ahoraStr = new Date().toISOString()
    const acum = (t.minutosPausada ?? 0) + (t.pausadaEn ? minutosLaboralesLogistica(t.pausadaEn, ahoraStr) : 0)
    await guardarTareaLogistica({ ...t, estado: 'en_curso', pausadaEn: undefined, minutosPausada: acum, bloqueoMotivo: undefined, bloqueos: cerrarBloqueoAbierto(t.bloqueos, ahoraStr) })
  }
  // BLOQUEAR: el operario marca la tarea como trabada por una causa externa.
  function bloquear(t: TareaLogistica) { setBloqueando(t); setMotivoBloq(MOTIVOS_BLOQUEO_LOG[0]) }
  async function confirmarBloqueo() {
    if (!bloqueando) return
    const ahoraStr = new Date().toISOString()
    const bloqueos = [...(bloqueando.bloqueos ?? []), { motivo: motivoBloq, inicio: ahoraStr }]
    await guardarTareaLogistica({ ...bloqueando, estado: 'bloqueada', pausadaEn: ahoraStr, bloqueoMotivo: motivoBloq, bloqueos })
    setBloqueando(null)
  }
  // FINALIZAR: abre el modal de confirmación (real vs estimado).
  function finalizar(t: TareaLogistica) { setCerrando(t); setNotaCierre('') }
  async function ejecutarCierre() {
    if (!cerrando) return
    const ahoraStr = new Date().toISOString()
    const acum = (cerrando.minutosPausada ?? 0) + (cerrando.pausadaEn ? minutosLaboralesLogistica(cerrando.pausadaEn, ahoraStr) : 0)
    await guardarTareaLogistica({
      ...cerrando, estado: 'finalizada', pausadaEn: undefined, minutosPausada: acum, bloqueoMotivo: undefined,
      bloqueos: cerrarBloqueoAbierto(cerrando.bloqueos, ahoraStr),
      finalizada: ahoraStr, finalizadaPor: usuario?.usuario,
      notaCierre: notaCierre.trim() || undefined,
    })
    setCerrando(null); setNotaCierre('')
  }
  // REASIGNAR rápido (Giuliano): cambia el/los responsables sin abrir la edición completa.
  function reasignar(t: TareaLogistica) { setReasignando(t); setReasignaResp(responsablesDe(t)) }
  async function confirmarReasignar() {
    if (!reasignando || reasignaResp.length === 0) return
    await guardarTareaLogistica({ ...reasignando, responsable: reasignaResp.join(', '), responsables: reasignaResp })
    setReasignando(null); setReasignaResp([])
  }
  async function reabrir(t: TareaLogistica) {
    // Reabre a "en curso" si ya se habia iniciado, o a "pendiente" si nunca arranco.
    //
    // v1.82: el hueco entre la finalización y ahora NO es trabajo. Antes se
    // borraba `finalizada` a secas y el tiempo activo pasaba a medirse de nuevo
    // desde el inicio hasta AHORA, así que una tarea cerrada el lunes y reabierta
    // el jueves sumaba tres días de "trabajo" que nadie hizo.
    // Se descuenta igual que una pausa y queda registrado para que se vea.
    const ahora = new Date().toISOString()
    const muerto = t.finalizada ? minutosLaboralesLogistica(t.finalizada, ahora) : 0
    const bloqueos = muerto > 0 && t.finalizada
      ? [...(t.bloqueos ?? []), { motivo: MOTIVO_REAPERTURA_LOG, inicio: t.finalizada, fin: ahora }]
      : t.bloqueos

    await guardarTareaLogistica({
      ...t,
      estado: t.iniciada ? 'en_curso' : 'pendiente',
      pausadaEn: undefined,
      bloqueoMotivo: undefined,
      finalizada: undefined,
      finalizadaPor: undefined,
      minutosPausada: (t.minutosPausada ?? 0) + muerto,
      bloqueos,
    })
    setMsg(muerto > 0
      ? `Tarea reabierta. Las ${fmtDur(muerto)} entre el cierre y ahora no se cuentan como trabajo.`
      : 'Tarea reabierta.')
  }

  // Minutos de pausa acumulados (incluye la pausa vigente si está pausada ahora).
  // v1.73: la cuenta vive en lib/tiemposLogistica.ts, compartida con el tablero
  // de reportes. Antes había una copia acá y otra allá.
  function minsPausa(t: TareaLogistica): number {
    return minutosPausaLog(t, ahoraISO)
  }
  // Tiempo activo real = transcurrido desde el inicio menos las pausas.
  function minsActivos(t: TareaLogistica): number {
    return minutosActivosLog(t, ahoraISO)
  }
  // Etiqueta de responsable(s) o "sin asignar".
  function respTxt(t: TareaLogistica) {
    const r = responsablesDe(t)
    if (r.length === 0) return <em style={{ color: 'var(--azul-claro)' }}>Sin asignar · la puede tomar cualquiera</em>
    return <>{r.length > 1 ? 'Responsables' : 'Responsable'} <strong>{r.join(', ')}</strong></>
  }
  async function borrar(t: TareaLogistica) {
    if (!window.confirm(`¿Eliminar la tarea "${t.titulo}"?`)) return
    // Si es una instancia recurrente, marcamos ese día como salteado para que el
    // motor NO la vuelva a generar (equivale a "no la dispares hoy", p.ej. feriado).
    if (t.plantillaId && t.fechaInstancia) {
      const p = misPlantillas.find((x) => x.id === t.plantillaId)
      if (p && !(p.salteos ?? []).includes(t.fechaInstancia)) {
        await guardarPlantilla({ ...p, salteos: [...(p.salteos ?? []), t.fechaInstancia] })
      }
    }
    await eliminarTareaLogistica(t)
  }

  // v1.43: el día puntual sí aplica a TODO (es una consulta corta de auditoría).
  const porDia = useMemo(
    () => filtroFecha ? tareas.filter((t) => fechaRefLog(t) === filtroFecha) : tareas,
    [tareas, filtroFecha],
  )
  // Las ABIERTAS se ven siempre completas: el período no las toca, así una tarea
  // vieja sin cerrar nunca queda escondida detrás de un filtro.
  const abiertasTodas = useMemo(() => porDia.filter((t) => t.estado !== 'finalizada'), [porDia])

  // Secciones visibles según el estado elegido (evita mostrar títulos vacíos al filtrar).
  const verPend = filtroEstado === 'todos' || filtroEstado === 'pendiente'
  const verCurso = filtroEstado === 'todos' || filtroEstado === 'en_curso' || filtroEstado === 'pausada' || filtroEstado === 'bloqueada'
  const verFin = filtroEstado === 'todos' || filtroEstado === 'finalizada'

  const pendientes = useMemo(() => abiertasTodas
    .filter((t) => t.estado === 'pendiente' && (filtroEstado === 'todos' || t.estado === filtroEstado))
    .sort((a, b) => (ORDEN_PRIO[a.prioridad] - ORDEN_PRIO[b.prioridad]) || (a.creada < b.creada ? -1 : 1)),
    [abiertasTodas, filtroEstado])
  // "En curso" incluye pausadas y bloqueadas (siguen abiertas, sólo detenidas).
  const enCurso = useMemo(() => abiertasTodas
    .filter((t) => t.estado !== 'pendiente' && (filtroEstado === 'todos' || t.estado === filtroEstado))
    .sort((a, b) => (ORDEN_PRIO[a.prioridad] - ORDEN_PRIO[b.prioridad]) || ((a.iniciada ?? '') < (b.iniciada ?? '') ? -1 : 1)),
    [abiertasTodas, filtroEstado])

  // v1.43: HISTORIAL de finalizadas. Acá SÍ manda el período (default mes actual)
  // + búsqueda por texto. Era la lista que crecía sin techo (100+ tarjetas).
  const finalizadasTodas = useMemo(() => porDia.filter((t) => t.estado === 'finalizada'), [porDia])
  const finalizadas = useMemo(() => {
    const r = rangoReporte(filtroPeriodo)
    // Con un día puntual elegido, ese día manda y el período no se aplica.
    let arr = filtroFecha ? finalizadasTodas : finalizadasTodas.filter((t) => enRango(t.finalizada ?? t.creada, r.desde, r.hasta))
    const q = buscar.trim().toLowerCase()
    if (q) arr = arr.filter((t) => `${t.titulo} ${t.detalle ?? ''} ${responsablesDe(t).join(' ')} ${t.notaCierre ?? ''}`.toLowerCase().includes(q))
    return arr.sort((a, b) => ((b.finalizada ?? '') < (a.finalizada ?? '') ? -1 : 1))
  }, [finalizadasTodas, filtroPeriodo, filtroFecha, buscar])
  // Al cambiar cualquier filtro del historial, se vuelve a la primera tanda.
  useEffect(() => { setTope(PAGINA_FIN) }, [filtroPeriodo, filtroFecha, buscar])
  const finalizadasVisibles = useMemo(() => finalizadas.slice(0, tope), [finalizadas, tope])

  // Indicadores. Prioridades y abiertas van SIEMPRE completas; las finalizadas y
  // el promedio de resolución siguen al período elegido.
  const ind = useMemo(() => {
    const nPend = abiertasTodas.filter((t) => t.estado === 'pendiente').length
    const porPrio = (p: PrioridadLog) => abiertasTodas.filter((t) => t.prioridad === p).length
    const tiempos = finalizadas.map((t) => minutosActivosLog(t, ahoraISO)).filter((m) => m > 0)
    const prom = tiempos.length ? Math.round(tiempos.reduce((a, b) => a + b, 0) / tiempos.length) : 0
    return { pend: nPend, curso: abiertasTodas.length - nPend, alta: porPrio('alta'), media: porPrio('media'), baja: porPrio('baja'), fin: finalizadas.length, prom }
  }, [abiertasTodas, finalizadas])

  // Panel "Tareas Repetitivas" (solo el encargado). El motor de generación de
  // arriba corre igual en esta vista, así no se frena la creación de instancias.
  if (esGiuliano && verRepetitivas) {
    return (
      <>
        <button className="btn" style={{ marginBottom: 12 }} onClick={() => setVerRepetitivas(false)}>← Volver a las tareas</button>
        <PlantillasRecurrentes origen={origen} roster={roster} />
      </>
    )
  }

  return (
    <>
      {esGiuliano && (
        <button className="btn" style={{ marginBottom: 12 }} onClick={() => setVerRepetitivas(true)}>🔁 Tareas repetitivas{misPlantillas.length ? ` (${misPlantillas.length})` : ''}</button>
      )}
      {/* Indicadores */}
      <div className="logi-kpis">
        <div className="logi-kpi"><div className="n">{ind.pend}</div><div className="l">Pendientes</div></div>
        <div className="logi-kpi"><div className="n" style={{ color: 'var(--naranja)' }}>{ind.curso}</div><div className="l">En curso</div></div>
        <div className="logi-kpi prio-alta"><div className="n">{ind.alta}</div><div className="l">Alta</div></div>
        <div className="logi-kpi prio-media"><div className="n">{ind.media}</div><div className="l">Media</div></div>
        <div className="logi-kpi prio-baja"><div className="n">{ind.baja}</div><div className="l">Baja</div></div>
        <div className="logi-kpi"><div className="n">{ind.fin}</div><div className="l">Finalizadas</div></div>
        <div className="logi-kpi"><div className="n">{ind.prom ? fmtDur(ind.prom) : '—'}</div><div className="l">Tiempo prom. resolución</div></div>
      </div>

      {/* Alta (solo Giuliano) */}
      {esGiuliano && (
        <div className="card">
          <div className="section-title">{tituloAlta}</div>
          <div className="form-grid">
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <label>Título / pedido</label>
              <input className="input" value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="ej. Llevar chapa 16/13 a Montaje PO Dist" />
            </div>
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <label>Detalle (opcional)</label>
              <AutoTextarea value={detalle} onChange={setDetalle} placeholder="cantidad, sector, observaciones…" />
            </div>
            <div className="field" style={{ gridColumn: '1 / -1' }}>
              <label>Responsable(s) — podés elegir varios</label>
              <SelectorResponsables seleccion={responsables} onChange={setResponsables} roster={roster} />
            </div>
            <div className="field">
              <label>Prioridad</label>
              <select className="input" value={prioridad} onChange={(e) => setPrioridad(e.target.value as PrioridadLog)}>
                {PRIORIDADES_LOG.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label>Fecha de inicio programada</label>
              <input type="date" className="input" value={fechaProg} min={hoyLocal()} onChange={(e) => setFechaProg(e.target.value)} />
            </div>
            <div className="field">
              <label>Tiempo estimado (min, opcional)</label>
              <input type="number" min={1} className="input" value={estimado} onChange={(e) => setEstimado(e.target.value)} placeholder="ej. 45" />
            </div>
          </div>
          <button className="btn btn-primary btn-bloque" style={{ marginTop: 10 }} onClick={crear}>＋ Crear tarea</button>
          {msg && <div className="meta" style={{ marginTop: 8 }}>{msg}</div>}
        </div>
      )}

      {/* v1.43: barra de filtros. El PERÍODO recorta solo el historial de
          finalizadas; estado, día y búsqueda aplican a todo el listado. */}
      <div className="filtros">
        <select className="select" value={filtroPeriodo} disabled={!!filtroFecha}
          title={filtroFecha ? 'Anulado por el filtro de día' : 'Período del historial de finalizadas'}
          onChange={(e) => setFiltroPeriodo(e.target.value as PeriodoReporte)}>
          {PERIODOS_HISTORIAL.map((p) => <option key={p.id} value={p.id}>Finalizadas · {p.label}</option>)}
        </select>
        <select className="select" value={filtroEstado} onChange={(e) => setFiltroEstado(e.target.value as 'todos' | EstadoLog)}>
          {ESTADOS_LOG.map((e) => <option key={e.id} value={e.id}>{e.label}</option>)}
        </select>
        <input type="date" className="select" value={filtroFecha} onChange={(e) => setFiltroFecha(e.target.value)} title="Filtrar por un día puntual (anula el período)" />
        {filtroFecha && <button className="btn" onClick={() => setFiltroFecha('')}>✕ Quitar día</button>}
        <input className="input" value={buscar} onChange={(e) => setBuscar(e.target.value)} placeholder="🔍 Buscar en finalizadas…" style={{ flex: 1, minWidth: 180 }} />
        {(filtroFecha || filtroPeriodo !== 'mes_actual' || filtroEstado !== 'todos' || buscar) && (
          <button className="btn" onClick={() => { setFiltroFecha(''); setFiltroPeriodo('mes_actual'); setFiltroEstado('todos'); setBuscar('') }}>↺ Limpiar filtros</button>
        )}
      </div>
      <div className="meta" style={{ marginBottom: 12 }}>
        Pendientes y en curso se muestran siempre completas. El período recorta solo el historial de finalizadas.
      </div>

      {/* Pendientes — el colaborador todavia no la arranco */}
      {verPend && <>
      <div className="section-title">Pendientes ({pendientes.length})</div>
      {pendientes.length === 0 ? <div className="empty">Sin tareas pendientes.</div> : pendientes.map((t) => {
        const disponible = disponibleHoy(t)
        return (
        <div className={'card logi-tarea ' + ('prio-' + t.prioridad)} key={t.id}>
          <div className="card-header">
            <div>
              <h3><span className={'prio-chip prio-' + t.prioridad}>{PRIO_LABEL[t.prioridad]}</span> {t.titulo}</h3>
              <div className="meta">
                {respTxt(t)} · Pedida {fechaCorta(t.creada)} {hhmm(t.creada)} · <strong style={{ color: 'var(--naranja)' }}>hace {fmtDur(minutosEsperaLog(t, ahoraISO))}</strong>
              </div>
              {/* v1.81: el detalle sale de la línea de metadatos y va en su
                  propio bloque, para poder respetar saltos de línea y espacios
                  (Giuliano pega tablas acá). Ver `.texto-libre` en index.css. */}
              {t.detalle ? <div className="meta texto-libre">{t.detalle}</div> : null}
              {t.fechaProgramada && (
                <div className="meta" style={{ marginTop: 4 }}>
                  🗓 Programada para: <strong style={{ color: disponible ? 'var(--estado-fin)' : 'var(--naranja)' }}>{fmtFechaProg(t.fechaProgramada)}</strong>
                  {!disponible && <> · <em>disponible ese día</em></>}
                </div>
              )}
            </div>
          </div>
          <div className="row-actions">
            <button className="btn btn-primary" style={{ flex: 1 }} disabled={!disponible} onClick={() => iniciar(t)}>
              {!disponible ? `🔒 Disponible el ${fmtFechaProg(t.fechaProgramada)}` : (responsablesDe(t).length ? '▶ Iniciar tarea' : '▶ Tomar tarea')}
            </button>
            {esGiuliano && <button className="btn" onClick={() => reasignar(t)}>⇄ Reasignar</button>}
            {esGiuliano && <button className="btn" onClick={() => repetir(t)}>🔁 Repetir</button>}
            {esGiuliano && <button className="btn" onClick={() => abrirEdicion(t)}>✎ Editar</button>}
            {esGiuliano && <button className="btn btn-rojo" onClick={() => borrar(t)}>🗑</button>}
          </div>
        </div>
      )})}
      </>}

      {/* En curso — iniciada, pendiente de finalizar. Pueden convivir varias en simultaneo */}
      {verCurso && <>
      <div className="section-title">En curso ({enCurso.length})</div>
      {enCurso.length === 0 ? <div className="empty">Sin tareas en curso.</div> : enCurso.map((t) => {
        const pausada = t.estado === 'pausada'
        const bloqueada = t.estado === 'bloqueada'
        const detenida = pausada || bloqueada
        return (
        <div className={'card logi-tarea ' + ('prio-' + t.prioridad)} key={t.id}>
          <div className="card-header">
            <div>
              <h3><span className={'prio-chip prio-' + t.prioridad}>{PRIO_LABEL[t.prioridad]}</span> {t.titulo}</h3>
              <div className="meta">
                {respTxt(t)} · Iniciada {t.iniciada ? `${fechaCorta(t.iniciada)} ${hhmm(t.iniciada)}` : '—'} · <strong style={{ color: 'var(--naranja)' }}>activa {fmtDur(minsActivos(t))}</strong>
                {detenida ? <> · <strong style={{ color: 'var(--rojo)' }}>{bloqueada ? 'bloqueada' : 'en pausa'} hace {fmtDur(minutosLaboralesLogistica(t.pausadaEn ?? ahoraISO, ahoraISO))}</strong></>
                  : (t.minutosPausada ? <> · pausas: {fmtDur(t.minutosPausada)}</> : null)}
              </div>
              {t.detalle ? <div className="meta texto-libre">{t.detalle}</div> : null}
              {bloqueada && t.bloqueoMotivo && (
                <div className="meta" style={{ marginTop: 4, color: 'var(--rojo)' }}>⛔ Bloqueada: <strong>{t.bloqueoMotivo}</strong></div>
              )}
            </div>
            <span className="estado-chip" style={{ background: detenida ? 'var(--rojo)' : 'var(--estado-proceso)' }}>{bloqueada ? 'Bloqueada' : pausada ? 'Pausada' : 'En curso'}</span>
          </div>
          <div className="row-actions">
            <button className="btn btn-verde" style={{ flex: 1 }} onClick={() => finalizar(t)}>✓ Marcar finalizada</button>
            {detenida
              ? <button className="btn btn-primary" onClick={() => reanudar(t)}>▶ Reanudar</button>
              : <>
                  <button className="btn" onClick={() => pausar(t)}>⏸ Pausar</button>
                  <button className="btn btn-rojo" onClick={() => bloquear(t)}>⛔ Bloquear</button>
                </>}
            {esGiuliano && <button className="btn" onClick={() => reasignar(t)}>⇄ Reasignar</button>}
            {esGiuliano && <button className="btn" onClick={() => abrirEdicion(t)}>✎ Editar</button>}
            {esGiuliano && <button className="btn btn-rojo" onClick={() => borrar(t)}>🗑</button>}
          </div>
        </div>
      )})}
      </>}

      {/* Finalizadas — historial recortado por período + búsqueda + paginado */}
      {verFin && <>
      <div className="section-title">
        Finalizadas · {filtroFecha ? fmtFechaProg(filtroFecha) : (PERIODOS_HISTORIAL.find((p) => p.id === filtroPeriodo)?.label ?? '')}
        {' '}({finalizadas.length}{finalizadasTodas.length !== finalizadas.length ? ` de ${finalizadasTodas.length}` : ''})
      </div>
      {finalizadas.length === 0
        ? <div className="empty">
            {finalizadasTodas.length === 0
              ? 'Aún no hay tareas finalizadas.'
              : `Ninguna finalizada con estos filtros. Hay ${finalizadasTodas.length} en el histórico — probá "Todas (histórico)".`}
          </div>
        : finalizadasVisibles.map((t) => (
        <div className="card" key={t.id}>
          <div className="card-header">
            <div>
              <h3><span className={'prio-chip prio-' + t.prioridad}>{PRIO_LABEL[t.prioridad]}</span> {t.titulo}</h3>
              <div className="meta">
                {respTxt(t)} · Pedida {fechaCorta(t.creada)} {hhmm(t.creada)} · Finalizada {t.finalizada ? `${fechaCorta(t.finalizada)} ${hhmm(t.finalizada)}` : '—'} · <strong style={{ color: 'var(--estado-fin)' }}>resuelta en {fmtDur(minsActivos(t))}</strong>{t.estimadoMin ? <> · estimado {fmtDur(t.estimadoMin)}</> : null}{t.minutosPausada ? <> · pausas: {fmtDur(t.minutosPausada)}</> : null}
                {vecesReabierta(t) > 0 ? <> · <strong style={{ color: 'var(--naranja)' }}>reabierta {vecesReabierta(t)} vez(ces)</strong></> : null}
              </div>
              {t.detalle ? <div className="meta texto-libre">{t.detalle}</div> : null}
              {t.notaCierre && <div className="meta texto-libre" style={{ fontStyle: 'italic' }}>📝 {t.notaCierre}</div>}
            </div>
            <span className="estado-chip e-finalizado">Finalizada</span>
          </div>
          <div className="row-actions">
            {esGiuliano && <button className="btn" onClick={() => reabrir(t)}>↩ Reabrir</button>}
            {esGiuliano && <button className="btn" onClick={() => repetir(t)}>🔁 Repetir</button>}
            {esGiuliano && <button className="btn btn-rojo" onClick={() => borrar(t)}>🗑</button>}
          </div>
        </div>
      ))}
      {/* Paginado: no se pintan cientos de tarjetas de una. */}
      {finalizadas.length > finalizadasVisibles.length && (
        <button className="btn btn-bloque" onClick={() => setTope((n) => n + PAGINA_FIN)}>
          ▼ Ver {Math.min(PAGINA_FIN, finalizadas.length - finalizadasVisibles.length)} más
          <span className="meta"> (mostrando {finalizadasVisibles.length} de {finalizadas.length})</span>
        </button>
      )}
      </>}

      {/* Modal "Repetir" — estilo alarma de celular: elegir los días */}
      {repitiendo && (
        <div className="modal-overlay" onClick={() => setRepitiendo(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="section-title" style={{ marginTop: 0 }}>🔁 Repetir tarea</div>
            <div className="meta" style={{ marginBottom: 14 }}>“{repitiendo.titulo}” · se creará automáticamente cada día elegido.</div>
            <div className="field" style={{ marginBottom: 8 }}>
              <label>¿Qué días se repite?</label>
              <SelectorDias seleccion={repDias} onChange={setRepDias} />
            </div>
            <div className="meta" style={{ marginBottom: 14 }}>
              El operario solo verá la del día; la siguiente aparece recién cuando finaliza la anterior.
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setRepitiendo(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={repDias.length === 0} onClick={() => void confirmarRepetir()}>Crear recurrencia</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal "¿Quién toma esta tarea?" — al tomar una tarea sin asignar */}
      {tomando && (
        <div className="modal-overlay" onClick={() => setTomando(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="section-title" style={{ marginTop: 0 }}>¿Quién toma esta tarea?</div>
            <div className="meta" style={{ marginBottom: 10 }}>{tomando.titulo}</div>
            <div className="field" style={{ marginBottom: 12 }}>
              <label>Colaborador(es)</label>
              <SelectorResponsables seleccion={quienToma} onChange={setQuienToma} roster={roster} />
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setTomando(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={quienToma.length === 0} onClick={() => void confirmarTomar()}>▶ Tomar e iniciar</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de edición (solo Giuliano) */}
      {editando && (
        <div className="modal-overlay" onClick={() => setEditando(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="section-title" style={{ marginTop: 0 }}>Editar tarea logística</div>
            <div className="field" style={{ marginBottom: 10 }}>
              <label>Título / pedido</label>
              <input className="input" value={eTitulo} onChange={(e) => setETitulo(e.target.value)} style={{ width: '100%' }} />
            </div>
            <div className="field" style={{ marginBottom: 10 }}>
              <label>Detalle (opcional)</label>
              <AutoTextarea value={eDetalle} onChange={setEDetalle} />
            </div>
            <div className="field" style={{ marginBottom: 12 }}>
              <label>Responsable(s) — podés elegir varios</label>
              <SelectorResponsables seleccion={eResponsables} onChange={setEResponsables} roster={roster} />
            </div>
            <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
              <div className="field" style={{ flex: 1 }}>
                <label>Prioridad</label>
                <select className="input" value={ePrioridad} onChange={(e) => setEPrioridad(e.target.value as PrioridadLog)} style={{ width: '100%' }}>
                  {PRIORIDADES_LOG.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Fecha de inicio programada</label>
                <input type="date" className="input" value={eFechaProg} onChange={(e) => setEFechaProg(e.target.value)} style={{ width: '100%' }} />
              </div>
              <div className="field" style={{ flex: 1 }}>
                <label>Tiempo estimado (min)</label>
                <input type="number" min={1} className="input" value={eEstimado} onChange={(e) => setEEstimado(e.target.value)} placeholder="opcional" style={{ width: '100%' }} />
              </div>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setEditando(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={!eTitulo.trim()} onClick={() => void guardarEdicion()}>Guardar cambios</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal BLOQUEAR — el operario marca la causa de la traba */}
      {bloqueando && (
        <div className="modal-overlay" onClick={() => setBloqueando(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="section-title" style={{ marginTop: 0 }}>⛔ Bloquear tarea</div>
            <div className="meta" style={{ marginBottom: 10 }}>{bloqueando.titulo}</div>
            <div className="field" style={{ marginBottom: 12 }}>
              <label>¿Por qué se traba? (causa)</label>
              <select className="input" value={motivoBloq} onChange={(e) => setMotivoBloq(e.target.value)} style={{ width: '100%' }}>
                {MOTIVOS_BLOQUEO_LOG.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setBloqueando(null)}>Cancelar</button>
              <button className="btn btn-rojo" onClick={() => void confirmarBloqueo()}>⛔ Marcar bloqueada</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal REASIGNAR rápido (Giuliano) */}
      {reasignando && (
        <div className="modal-overlay" onClick={() => setReasignando(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="section-title" style={{ marginTop: 0 }}>⇄ Reasignar tarea</div>
            <div className="meta" style={{ marginBottom: 10 }}>{reasignando.titulo}</div>
            <div className="field" style={{ marginBottom: 12 }}>
              <label>Nuevo(s) responsable(s)</label>
              <SelectorResponsables seleccion={reasignaResp} onChange={setReasignaResp} roster={roster} />
            </div>
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setReasignando(null)}>Cancelar</button>
              <button className="btn btn-primary" disabled={reasignaResp.length === 0} onClick={() => void confirmarReasignar()}>Reasignar</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal CIERRE — confirmación de tiempo real vs estimado */}
      {cerrando && (() => {
        const real = minsActivos(cerrando)
        const est = cerrando.estimadoMin ?? 0
        const desvio = est > 0 ? real - est : 0
        return (
          <div className="modal-overlay" onClick={() => setCerrando(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <div className="section-title" style={{ marginTop: 0 }}>✓ Confirmar cierre</div>
              <div className="meta" style={{ marginBottom: 10 }}>{cerrando.titulo}</div>
              <div className="card" style={{ display: 'flex', gap: 20, marginBottom: 12 }}>
                <div><div className="meta">Estimado</div><strong>{est > 0 ? fmtDur(est) : '—'}</strong></div>
                <div><div className="meta">Real (activo)</div><strong style={{ color: 'var(--naranja)' }}>{fmtDur(real)}</strong></div>
                {est > 0 && <div><div className="meta">Desvío</div><strong style={{ color: desvio > 0 ? 'var(--rojo)' : 'var(--estado-fin)' }}>{desvio > 0 ? '+' : ''}{fmtDur(Math.abs(desvio))}</strong></div>}
              </div>
              <div className="field" style={{ marginBottom: 12 }}>
                <label>Nota (opcional) — ¿tomó lo previsto? ¿por qué se desvió?</label>
                <AutoTextarea value={notaCierre} onChange={setNotaCierre} placeholder="ej. tardó más por espera de autoelevador" />
              </div>
              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setCerrando(null)}>Cancelar</button>
                <button className="btn btn-verde" onClick={() => void ejecutarCierre()}>✓ Confirmar y finalizar</button>
              </div>
            </div>
          </div>
        )
      })()}
    </>
  )
}
