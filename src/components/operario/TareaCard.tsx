import { useEffect, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import type { Tarea, CausaParada, DatosBobinado } from '../../types'
import { sectorById, causaLabel, requiereDatosBobinado, esCausaLogistica, nombreSemielaborado, minutosRecupTarea,
  esMontajeRural, esCuentaEquipo, colaboradoresReales } from '../../types'
import { guardarTarea, guardarLaboratorio, refrescarPreparacionMaterial } from '../../sync/syncEngine'
import type { TareaLaboratorio } from '../../types'
import { useAuth } from '../../auth/AuthContext'
import { hhmm, cronometro, fmtDur, fechaCorta } from '../../lib/time'
import { calcularTiempoNetoProductivo, calcularTiempoProductivo, recuperacionDiariaVigente } from '../../lib/calendario'
import { componentePorCodigo, descripcionSemiTarea } from '../../data/catalogo'
import { cantidadTarea } from '../../lib/saldoOF'
import { esperaMateriales } from '../../lib/preparacionMaterial'
import MaterialesTarea from '../MaterialesTarea'
import { MAX_LOTE, requiereLote, validarLote } from '../../lib/loteProducido'
import { tiempoNetoMin } from '../../lib/kpi'
import ModalParada from './ModalParada'
import ConfirmarAccion from '../ui/ConfirmarAccion'
import PreguntaCalidad from './PreguntaCalidad'
import VisorPlano from '../planos/VisorPlano'
import { generarAvisoDesdeParada, esCausaMantenimiento } from '../../mantenimiento/avisos'
import { noConformidadDesdeDefectoTarea, noConformidadDesdeParada, paradasCalidad } from '../../sgo/integraciones'
import ChecklistCalidad, { type ResultadoChecklist } from '../../calidad/ChecklistCalidad'
import { CIRCUITO_ENCARGADO, MARCA_CIRCUITO, esDefectoDePlanilla, formularioParaTarea, idControlTarea, textoDefecto, type ControlCalidad } from '../../calidad/controles'
import { bobinasDeTarea } from '../../calidad/bobinasPA'
import { constructivoDe, type FormularioId } from '../../calidad/formularios'
import { defectoVaAlEncargado, paradaVaAlEncargado } from '../../calidad/circuitoRetrabajo'
import { guardarControlCalidad } from '../../sync/syncEngine'
import { ModalTarjetaOperario, useTarjetasBobina } from '../../calidad/TarjetaBobina'
import { pideTarjeta, tarjetasDeTarea } from '../../calidad/bobinas'

const ESTADO_CHIP: Record<string, string> = {
  pendiente: 'e-pendiente', en_proceso: 'e-proceso', pausada: 'e-pausa', finalizada: 'e-finalizado',
}
const ESTADO_TXT: Record<string, string> = {
  pendiente: 'Pendiente', en_proceso: 'En proceso', pausada: 'Pausada', finalizada: 'Finalizada',
}

export default function TareaCard({ tarea, onIniciar }: { tarea: Tarea; onIniciar?: () => void }) {
  const { usuario } = useAuth()
  const [modal, setModal] = useState(false)
  const [ahora, setAhora] = useState(Date.now())
  const sector = sectorById(tarea.sectorId)
  // v1.18: puede haber VARIAS paradas abiertas a la vez (ej. material + almuerzo).
  // La "primaria" (la más reciente) es la que se muestra y la que cierra "Reanudar".
  const paradasAbiertas = [...tarea.paradas.filter((p) => !p.fin)].sort((a, b) => (a.inicio < b.inicio ? 1 : -1))
  const paradaAbierta = paradasAbiertas[0]
  const otrasAbiertas = paradasAbiertas.length - 1
  // v1.13: estado de la solicitud de material (si la parada abierta es de logistica).
  const solicitud = useLiveQuery(
    async () => (paradaAbierta ? await db.solicitudesLogistica.get(paradaAbierta.id) : undefined),
    [paradaAbierta?.id],
  )

  // Campos tecnicos de bobinado (solo sectores AT/BT). null = no aplica.
  const reqBob = requiereDatosBobinado(tarea.sectorId)
  const [diamInt, setDiamInt] = useState(tarea.datosBobinado?.diametroInternoMm?.toString() ?? '')
  const [diamExt, setDiamExt] = useState(tarea.datosBobinado?.diametroExternoMm?.toString() ?? '')
  const [codBob, setCodBob] = useState(tarea.datosBobinado?.codigoBobina ?? '')
  const [errBob, setErrBob] = useState('')

  // Tick para cronometros vivos.
  useEffect(() => {
    if (tarea.estado === 'en_proceso' || tarea.estado === 'pausada') {
      const id = setInterval(() => setAhora(Date.now()), 1000)
      return () => clearInterval(id)
    }
  }, [tarea.estado])

  // v1.74: TABLET COMPARTIDA (solo Montaje Rural). La tablet entra con la cuenta
  // de equipo, así que el responsable real se elige en el desplegable de la
  // tarjeta. Todo lo de acá está aislado tras `tabletCompartida`: el resto de la
  // planta sigue funcionando exactamente igual.
  const tabletCompartida = esMontajeRural(tarea.sectorId)
  const usuarios = useLiveQuery(() => db.usuarios.toArray(), []) ?? []
  const roster = tabletCompartida ? colaboradoresReales(tarea.sectorId, usuarios) : []
  // v2.33: N° de OF para el título. Con la integración SAP la OF pasa a ser el
  // dato de trazabilidad de la planta: es lo primero que tiene que leer el
  // operario. Se busca por `ordenId` (la tarea guarda el id, no el número), así
  // que si la planificadora corrige el número en la orden, la tarjeta se
  // actualiza sola. Las reparaciones no tienen orden y no muestran nada.
  const orden = useLiveQuery(
    () => (tarea.ordenId ? db.ordenes.get(tarea.ordenId) : undefined),
    [tarea.ordenId],
  )
  // v2.70: LOTE DE LA PIEZA. Si la OF es de SAP y el artículo maneja lote, el
  // operario lo carga antes de finalizar (lib/loteProducido decide cuándo).
  const articulo = useLiveQuery(
    () => (orden?.itemCode ? db.articulosSap.get(orden.itemCode) : undefined),
    [orden?.itemCode],
  )
  const reqLote = requiereLote(tarea, orden, articulo)
  const [lote, setLote] = useState(tarea.loteProducido ?? '')
  const [errLote, setErrLote] = useState('')
  // v3.00: en bobinado el CÓDIGO DE BOBINA es el lote (Lorenzo, 28/12/2026): se
  // carga una sola vez, en ese casillero, y es el lote con el que entra a SAP.
  const loteEsCodigo = reqLote && !!reqBob?.codigo
  const loteActual = loteEsCodigo ? codBob : lote
  const [asignando, setAsignando] = useState(false)

  /** Asigna (o desasigna) el responsable REAL de la tarea. Escribe en Dexie y
   *  encola el cambio: funciona sin señal, como el resto de la app. */
  async function asignarOperario(operarioId: string) {
    setAsignando(true)
    await guardarTarea({ ...tarea, operarioId: operarioId || undefined })
    setAsignando(false)
  }

  // ============================================================
  // v2.45 — CONFIRMACIÓN ANTES DE CADA ACCIÓN.
  // En planta se tocaba la tablet sin querer y se arrancaba una tarea que no
  // era, se iniciaba una parada o se finalizaba. Ahora Iniciar, Iniciar parada,
  // Reanudar y Finalizar piden un "¿Estás seguro?" con los datos de la pieza.
  // Las funciones de abajo no cambian: solo se las llama después del "Sí".
  // ============================================================
  const [confirmar, setConfirmar] = useState<null | 'iniciar' | 'finalizar' | 'reanudar'>(null)
  // v2.80: planilla de control de calidad abierta al finalizar (con lo ya validado).
  const [checklist, setChecklist] = useState<null | {
    formularioId?: FormularioId
    elegirHerreria: boolean
    datosBobinado: DatosBobinado | null
    loteProducido?: string
  }>(null)
  // v3.05: lotes de bobinas y núcleo para la planilla de Parte Activa.
  const planillaPA = checklist?.formularioId === 'pa_dist' || checklist?.formularioId === 'pa_rural'
  const [lotesPA, setLotesPA] = useState<Record<string, string>>()
  useEffect(() => {
    if (!planillaPA) { setLotesPA(undefined); return }
    let vivo = true
    void bobinasDeTarea(tarea).then((x) => { if (vivo) setLotesPA(x) })
    return () => { vivo = false }
    // Solo al abrir la planilla: la tarea cambia de referencia mientras se completa.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planillaPA, tarea.id])
  // v2.88: sectores sin planilla: OK / con defecto / volver.
  const [calidadSimple, setCalidadSimple] = useState<null | { datosBobinado: DatosBobinado | null; loteProducido?: string }>(null)
  const [paradaPendiente, setParadaPendiente] = useState<{ causa: CausaParada; obs: string } | null>(null)
  // v2.84: tarjeta "Identificación de bobina" (Bobinado BT/AT, después de finalizar).
  const etapaBobina = pideTarjeta(tarea)
  const tarjetasBobina = useTarjetasBobina()
  const nTarjetas = etapaBobina ? tarjetasDeTarea(tarjetasBobina, tarea).length : 0
  const [verTarjeta, setVerTarjeta] = useState(false)

  // v3.01: no se arranca hasta que Logística entregue (lib/preparacionMaterial
  // decide cuándo aplica). Se lee siempre fresco de la base local.
  async function faltaEntrega(): Promise<boolean> {
    if (tarea.estado !== 'pendiente' || !tarea.componenteCodigo) return false
    const [o, receta, prep] = await Promise.all([
      tarea.ordenId ? db.ordenes.get(tarea.ordenId) : undefined,
      db.materialesReceta.where('parentCode').equals(tarea.componenteCodigo).count(),
      db.preparacionesMaterial.get(tarea.id),
    ])
    return esperaMateriales(tarea, o, receta > 0, prep)
  }
  const esperando = useLiveQuery(faltaEntrega, [tarea]) ?? false
  const enPreparacion = useLiveQuery(async () => (await db.preparacionesMaterial.get(tarea.id))?.estado === 'en_preparacion', [tarea.id]) ?? false
  const [consultando, setConsultando] = useState(false)

  async function pedirIniciar() {
    // Misma guarda que `iniciar`, pero ANTES de preguntar: no tiene sentido
    // confirmar algo que después igual se rechaza.
    if (tabletCompartida && !tarea.operarioId && esCuentaEquipo(usuario)) {
      window.alert('Antes de arrancar, elegí quién va a hacer esta tarea en la lista de arriba a la derecha.')
      return
    }
    if (await faltaEntrega()) {
      // Puede que Logística ya haya entregado y el aviso no haya llegado a este equipo.
      setConsultando(true)
      await refrescarPreparacionMaterial(tarea.id)
      setConsultando(false)
      if (await faltaEntrega()) {
        window.alert('Todavía no podés iniciar esta tarea: Logística no entregó los materiales.\n\nSe habilita cuando Logística toque «Entregado». Si ya te los trajeron, avisales que lo marquen' + (navigator.onLine ? '.' : ' y revisá el Wi-Fi: este equipo está sin conexión.'))
        return
      }
    }
    setConfirmar('iniciar')
  }

  async function iniciar() {
    // Se estampa el operario que ejecuta (trazabilidad y KPIs); la asignacion es por maquina.
    // v1.74: en la tablet compartida NUNCA se estampa la cuenta de equipo — si se
    // estampara, todas las tareas quedarían a nombre del "Equipo" y el Gantt las
    // apilaría en una sola fila en vez de mostrarlas por persona.
    const yoSoyEquipo = esCuentaEquipo(usuario)
    if (tabletCompartida && !tarea.operarioId && yoSoyEquipo) {
      window.alert('Antes de arrancar, elegí quién va a hacer esta tarea en la lista de arriba a la derecha.')
      return
    }
    await guardarTarea({
      ...tarea, estado: 'en_proceso',
      inicioReal: tarea.inicioReal ?? new Date().toISOString(),
      operarioId: tarea.operarioId ?? (yoSoyEquipo ? undefined : usuario?.id),
    })
    // v1.16: al iniciar, la vista salta al filtro "En curso" para que el operario
    // vea la tarea que arranco y no inicie otra por error.
    onIniciar?.()
  }

  // v1.40: la recuperacion es POR TAREA y FRACCIONAL (30 o 60 min). El operario
  // elige cuanto se queda; se guarda la cantidad exacta en minutosRecuperacion.
  // (Mantenemos activaHoraRecuperacion sincronizado por compatibilidad con datos
  // viejos / consultas que aun lean el booleano.)
  const [modalRecup, setModalRecup] = useState(false)
  async function setRecup(min: number) {
    setModalRecup(false)
    await guardarTarea({ ...tarea, minutosRecuperacion: min, activaHoraRecuperacion: min > 0 })
  }
  async function confirmarParada(causa: CausaParada, obs: string) {
    setModal(false)
    const p = { id: crypto.randomUUID(), tareaId: tarea.id, causa, inicio: new Date().toISOString(), observacion: obs || undefined }
    await guardarTarea({ ...tarea, estado: 'pausada', paradas: [...tarea.paradas, p] })
    // v2.91: los retrabajos ya no van directo a SGO. Le aparecen al encargado,
    // que registra la causa y recién ahí los manda (ver calidad/circuitoRetrabajo).
    if (paradasCalidad({ ...tarea, paradas: [p] }).length && !paradaVaAlEncargado(p)) {
      void noConformidadDesdeParada(tarea, p, usuario?.usuario ?? 'produccion')
    }
    // v1.66: puente Produccion -> Mantenimiento. La parada con causa mant_*
    // genera SOLA el aviso de falla (cola offline; nunca bloquea el registro).
    if (esCausaMantenimiento(causa)) {
      void generarAvisoDesdeParada(tarea, p, usuario?.usuario ?? '')
    }
  }
  // v1.18: cierra SOLO la parada primaria (la más reciente). Si quedan otras
  // abiertas (ej. material), la tarea SIGUE pausada mostrando ese motivo; recién
  // vuelve a "en proceso" cuando no queda ninguna parada abierta.
  async function reanudar() {
    // v1.77 — BUG DE PLANTA: el boton "Reanudar" no hacia NADA y la tarea quedaba
    // pausada para siempre. Se renderiza con estado === 'pausada', pero esta
    // funcion arrancaba con `if (!paradaAbierta) return`, un no-op silencioso.
    //
    // Una tarea puede quedar 'pausada' SIN ninguna parada abierta cuando el
    // espejo local se desincroniza (ver onTareaChange en syncEngine: el estado
    // llega de la nube y las paradas son las locales). Ahi el operario no tenia
    // NINGUNA forma de salir.
    //
    // Sin parada abierta no hay nada que cerrar ni que justificar, asi que la
    // tarea simplemente vuelve a 'en_proceso'. No se inventa ninguna parada:
    // los tiempos ya registrados quedan intactos.
    if (!paradaAbierta) {
      if (tarea.estado === 'pausada') await guardarTarea({ ...tarea, estado: 'en_proceso' })
      return
    }
    const ahoraISO = new Date().toISOString()
    const paradas = tarea.paradas.map((p) => (p.id === paradaAbierta.id ? { ...p, fin: ahoraISO } : p))
    const siguenAbiertas = paradas.some((p) => !p.fin)
    await guardarTarea({ ...tarea, paradas, estado: siguenAbiertas ? 'pausada' : 'en_proceso' })
  }
  // Valida y arma los datos de bobinado requeridos por el sector.
  function validarBobinado(): DatosBobinado | null | false {
    if (!reqBob) return null // el sector no requiere datos de bobinado
    const externo = Number(diamExt)
    if (reqBob.externo && (!diamExt.trim() || !(externo > 0))) {
      setErrBob('Ingresa el diametro externo (mm).'); return false
    }
    let interno: number | undefined
    if (reqBob.interno) {
      interno = Number(diamInt)
      if (!diamInt.trim() || !(interno > 0)) { setErrBob('Ingresa el diametro interno (mm).'); return false }
    }
    if (reqBob.codigo && !codBob.trim()) { setErrBob('Ingresa el codigo de bobina.'); return false }
    setErrBob('')
    return {
      diametroInternoMm: reqBob.interno ? interno : undefined,
      diametroExternoMm: reqBob.externo ? externo : undefined,
      codigoBobina: reqBob.codigo ? codBob.trim() : undefined,
    }
  }

  async function finalizar() {
    // v1.92: NO se puede finalizar una tarea que nunca arrancó.
    // Sin esta guarda quedaba `estado: 'finalizada'` con `inicioReal` vacío, y
    // eso rompía dos cosas a la vez: en el Gantt la barra se dibujaba VERDE
    // CLARO en su horario planificado (el planificador la veía como estimada), y
    // en los KPIs entraba con Real 0, Demorado 0 y Demora justificada 0, bajando
    // los promedios sin que se notara. Apareció en Montaje PO Rural, donde se
    // trabaja con tablet compartida.
    if (!tarea.inicioReal) {
      window.alert('Esta tarea no se puede finalizar porque nunca se inició.\n\nTocá "▶ Iniciar tarea" primero: sin hora de arranque no se puede medir cuánto llevó.')
      return
    }
    // v2.79: un transformador NO pasa a Laboratorio sin N° de serie. Al
    // finalizar Montaje PO se crea su ficha de ensayo, así que sin serie no se
    // finaliza: la serie la carga Planificación en la tarea (Editar tarea).
    if ((tarea.sectorId === 'montaje_po_dist' || tarea.sectorId === 'montaje_po_rural') && !tarea.nroTransformador?.trim()) {
      window.alert('Esta tarea no tiene N° de serie del transformador.\n\nSin serie no puede pasar a Laboratorio. Pedile a Planificación que lo cargue en la tarea y después volvé a tocar Finalizar.')
      return
    }
    const datosBobinado = validarBobinado()
    if (datosBobinado === false) return // falta data obligatoria de bobinado
    // v2.70: lote de la pieza, obligatorio si el artículo maneja lote en SAP.
    let loteProducido = tarea.loteProducido
    if (reqLote) {
      const v = validarLote(loteActual)
      if (!v.ok) { (loteEsCodigo ? setErrBob : setErrLote)(v.error); window.alert(v.error); return }
      setErrLote('')
      loteProducido = v.lote
    }
    // v2.80: si el sector tiene planilla RIT, se completa la planilla en vez
    // del "¿la pieza está OK?". La tarea se cierra cuando se guarda la planilla.
    const fid = formularioParaTarea(tarea, componentePorCodigo(tarea.componenteCodigo)?.categoria)
    if (fid) {
      setChecklist({
        formularioId: fid === 'elegir_herreria' ? undefined : fid,
        elegirHerreria: fid === 'elegir_herreria',
        datosBobinado, loteProducido,
      })
      return
    }
    // v2.88: antes era confirm() (Cancelar = defecto). Ver PreguntaCalidad.
    setCalidadSimple({ datosBobinado, loteProducido })
  }

  // v2.80: guarda la planilla y cierra la tarea con su resultado. Un "No" no
  // frena: la tarea queda con defecto y le llega al encargado, que decide qué
  // puntos van a retrabajo (v2.85: ya no abre SGO solo).
  async function guardarChecklist(r: ResultadoChecklist) {
    if (!checklist) return
    const ahoraISO = new Date().toISOString()
    // Tablet compartida: firma la persona que hizo la tarea, no la cuenta de equipo.
    const firma = esCuentaEquipo(usuario)
      ? (usuarios.find((u) => u.id === tarea.operarioId)?.usuario ?? usuario?.usuario)
      : usuario?.usuario
    const c: ControlCalidad = {
      id: idControlTarea(tarea.id),
      formulario: r.formulario.id, rit: r.formulario.rit, version: r.formulario.version,
      tareaId: tarea.id, sectorId: tarea.sectorId, linea: sector.linea,
      modelo: tarea.modelo, nroSerie: tarea.nroTransformador || undefined, ot: orden?.nroOrden,
      respuestas: r.respuestas, datos: { ...r.datos, [MARCA_CIRCUITO]: CIRCUITO_ENCARGADO }, resultado: r.resultado, itemsNo: r.noItems.length,
      completadoPor: firma, completadoEn: ahoraISO, actualizado: ahoraISO,
    }
    await guardarControlCalidad(c)
    const { datosBobinado, loteProducido } = checklist
    setChecklist(null)
    await cerrarTarea(r.resultado === 'ok', textoDefecto(r.formulario, r.noItems), datosBobinado, loteProducido)
  }

  async function cerrarTarea(ok: boolean, defecto: string | undefined, datosBobinado: DatosBobinado | null, loteProducido: string | undefined) {
    const finReal = new Date().toISOString()
    const paradas = tarea.paradas.map((p) => (p.fin ? p : { ...p, fin: finReal }))
    // La hora de recuperacion es la de ESTA tarea (toggle por tarjeta).
    const duracionEfectivaMin = tarea.inicioReal
      ? calcularTiempoNetoProductivo(new Date(tarea.inicioReal), new Date(finReal), {
          recupMin: minutosRecupTarea(tarea),
        })
      : 0
    const tareaFinalizada: Tarea = {
      ...tarea, estado: 'finalizada', finReal, calidadOk: ok, defecto, paradas,
      duracionEfectivaMin,
      datosBobinado: datosBobinado ?? tarea.datosBobinado,
      loteProducido,
    }
    await guardarTarea(tareaFinalizada)
    // v2.85: acá estaba el disparo automático a SGO. Si el defecto salió de una
    // planilla lo decide el encargado; el automático queda solo para los sectores
    // sin planilla ("¿la pieza está OK?"), que no tienen ese paso.
    // v2.91: ese también pasa primero por el encargado.
    if (!ok && !esDefectoDePlanilla(defecto) && !defectoVaAlEncargado(tareaFinalizada)) void noConformidadDesdeDefectoTarea(tareaFinalizada, usuario?.usuario ?? 'produccion')

    // v1.37: PUENTE A LABORATORIO. Al finalizar una tarea de Montaje PO, el trafo
    // está terminado -> se crea automáticamente una tarea de ensayo (una sola vez).
    const esMontajePO = tarea.sectorId === 'montaje_po_dist' || tarea.sectorId === 'montaje_po_rural'
    if (esMontajePO) {
      const yaExiste = await db.laboratorio.where('tareaOrigenId').equals(tarea.id).count()
      if (yaExiste === 0) {
        const orden = tarea.ordenId ? await db.ordenes.get(tarea.ordenId) : undefined
        const lab: TareaLaboratorio = {
          id: crypto.randomUUID(),
          modelo: tarea.modelo,
          cliente: tarea.cliente || undefined,
          nroSerie: tarea.nroTransformador || undefined,
          ot: orden?.nroOrden,
          linea: tarea.sectorId.includes('rural') ? 'rural' : 'distribucion',
          ordenId: tarea.ordenId,
          tareaOrigenId: tarea.id,
          estado: 'pendiente',
          creada: finReal,
          creadaPor: usuario?.usuario,
        }
        await guardarLaboratorio(lab)
      }
    }
  }

  // "Paradas" en la tarjeta = SUMA de TODAS las paradas registradas (productivas y
  // no productivas), midiendo cada una en minutos LABORABLES y ACOTADA a su día de
  // inicio. El acote evita que una parada dejada abierta que cruza la noche (su fin
  // queda en la mañana siguiente) acumule las horas de dos días e infle el total
  // (ej. una parada real de ~1h figuraba como 5h). Solo afecta lo que ve el operario;
  // los KPI de eficiencia siguen usando minutosParada canónico.
  const totalParada = tarea.paradas.reduce((acc, p) => {
    if (!p.fin) return acc
    const ini = new Date(p.inicio)
    const finDiaInicio = new Date(ini); finDiaInicio.setHours(24, 0, 0, 0) // 00:00 del día siguiente
    const fin = new Date(p.fin)
    const finAcotado = fin < finDiaInicio ? fin : finDiaInicio
    return acc + calcularTiempoNetoProductivo(ini, finAcotado, { recupMin: minutosRecupTarea(tarea), sinAlmuerzo: true })
  }, 0)
  // "Ejecutado en" = Tiempo NETO de trabajo del operario = Tiempo Real laborable
  // (ya sin horas de planta cerrada ni almuerzo) MENOS las paradas operativas
  // (demoras justificadas: corte de luz, replanificación, espera de material, etc.).
  // Usa la función canónica del backend (tiempoNetoMin); no se toca nada global.
  // v1.45: mientras la tarea está en curso también se mide en HORAS HÁBILES (antes
  // restaba crudo: una tarea abierta de un día para el otro mostraba la noche entera).
  const ejecutado = tarea.estado === 'finalizada'
    ? tiempoNetoMin(tarea)
    : (tarea.inicioReal ? calcularTiempoProductivo(tarea.inicioReal, new Date().toISOString(), minutosRecupTarea(tarea)) : 0)

  // Titulo principal = SEMIELABORADO completo (o "PROTOTIPO · nota" si es prueba).
  const comp = componentePorCodigo(tarea.componenteCodigo)
  const titulo = nombreSemielaborado(tarea, descripcionSemiTarea(tarea))
  // v2.55: unidades de esta tarea (una OF de SAP se reparte entre estaciones).
  // Se muestra solo si es más de 1: las de siempre se ven igual que antes.
  const cant = cantidadTarea(tarea)

  // v2.45: lo que el operario ve en la confirmación para verificar que es la
  // pieza correcta antes de tocar "Sí".
  const responsable = tarea.operarioId ? usuarios.find((u) => u.id === tarea.operarioId)?.nombre : undefined
  const detallePieza = (
    <>
      {orden?.nroOrden && <div>OF <strong>{orden.nroOrden}</strong></div>}
      <div><strong>{titulo}</strong>{tarea.fase ? ` · ${tarea.fase}` : ''}</div>
      {cant > 1 && <div>Cantidad: <strong>{cant} unidades</strong></div>}
      {tarea.nroTransformador && <div>N° transformador: <strong>{tarea.nroTransformador}</strong></div>}
      {/* v2.70: el lote, para que el operario lo confirme antes de cerrar. */}
      {/* v3.00: el lote se carga al terminar; reclamarlo al INICIAR confundía. */}
      {reqLote && (loteActual.trim()
        ? <div>Lote: <strong>{loteActual.trim()}</strong></div>
        : confirmar === 'finalizar' && <div style={{ color: 'var(--rojo)', fontWeight: 700 }}>⚠ Falta cargar el número de lote</div>)}
      <div className="meta">{sector.nombre}{responsable ? ` · ${responsable}` : ''}</div>
    </>
  )

  return (
    <div className="card">
      <div className="card-header">
        <div>
          {/* v2.33: la OF va ADENTRO del mismo <h3>, así tiene exactamente el
              tamaño y el peso del título, en todas las áreas. */}
          <h3>{orden?.nroOrden ? `${orden.nroOrden} - ` : ''}{titulo}{tarea.fase ? ` · ${tarea.fase}` : ''}{cant > 1 ? ` · ${cant} u.` : ''}</h3>
          {/* v2.87: el N° es lo que se compara con la pieza: va grande y arriba. */}
          {tarea.nroTransformador && <div className="tarea-nro">N° <strong>{tarea.nroTransformador}</strong></div>}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 6 }}>
          <span className={'estado-chip ' + ESTADO_CHIP[tarea.estado]}>{ESTADO_TXT[tarea.estado]}</span>
          {/* v1.74: selector de responsable REAL (solo Montaje Rural). */}
          {tabletCompartida && tarea.estado !== 'finalizada' && (
            <select
              className="select select-operario"
              value={tarea.operarioId ?? ''}
              disabled={asignando}
              onChange={(e) => void asignarOperario(e.target.value)}
              title="Quién hace esta tarea"
            >
              <option value="">👤 ¿Quién la hace?</option>
              {roster.map((u) => <option key={u.id} value={u.id}>{u.nombre}</option>)}
            </select>
          )}
        </div>
      </div>

      {/* v2.79: avisar ANTES de llegar a Finalizar que falta la serie. */}
      {(tarea.sectorId === 'montaje_po_dist' || tarea.sectorId === 'montaje_po_rural') && !tarea.nroTransformador?.trim() && tarea.estado !== 'finalizada' && (
        <div className="meta" style={{ color: 'var(--rojo)', fontWeight: 700, marginBottom: 4 }}>
          ⚠ Falta el N° de serie: sin él no se puede finalizar ni pasar a Laboratorio. Avisá a Planificación.
        </div>
      )}
      {/* Banner de parada en curso (v1.18: puede haber varias abiertas a la vez). */}
      {paradaAbierta && (
        <div className="parada-activa">
          <div>
            <div className="t">PAUSADO · {causaLabel(paradaAbierta.causa)}{otrasAbiertas > 0 ? ` · +${otrasAbiertas} parada(s) más` : ''}</div>
            <div className="meta">Desde {hhmm(paradaAbierta.inicio)} · <span className="timer">{cronometro(paradaAbierta.inicio, ahora)}</span></div>
            {otrasAbiertas > 0 && (
              <div className="meta" style={{ marginTop: 2 }}>
                También abierta(s): {paradasAbiertas.slice(1).map((p) => causaLabel(p.causa)).join(', ')}
              </div>
            )}
            {/* v1.13: feedback de logistica si es una espera de material */}
            {esCausaLogistica(paradaAbierta.causa) && (
              solicitud?.estado === 'entregado'
                ? <div className="badge-mat entregado">✓ Material entregado</div>
                : solicitud?.estado === 'en_camino'
                  ? <div className="badge-mat camino">🚚 Material en preparación{solicitud.asignado ? ` · ${solicitud.asignado}` : ''}</div>
                  : <div className="badge-mat pedido">📦 Pedido de material registrado</div>
            )}
          </div>
        </div>
      )}

      {/* Cronometro de ejecucion en curso */}
      {tarea.estado === 'en_proceso' && tarea.inicioReal && (
        <div className="tarea-crono">
          <span className="meta">Tiempo en curso</span> <span className="timer">{cronometro(tarea.inicioReal, ahora)}</span>
        </div>
      )}

      {/* Campos tecnicos de bobinado (capturados antes de finalizar) */}
      {reqBob && tarea.estado === 'en_proceso' && (
        <div className="bobinado-box">
          <div className="meta" style={{ marginBottom: 8 }}>Datos de bobinado (obligatorios para finalizar)</div>
          <div className="form-grid">
            {reqBob.interno && (
              <div className="field">
                <label>Diametro interno (mm)</label>
                <input className="input" type="number" inputMode="decimal" min={0} value={diamInt} onChange={(e) => setDiamInt(e.target.value)} placeholder="0" />
              </div>
            )}
            {reqBob.externo && (
              <div className="field">
                <label>Diametro externo (mm)</label>
                <input className="input" type="number" inputMode="decimal" min={0} value={diamExt} onChange={(e) => setDiamExt(e.target.value)} placeholder="0" />
              </div>
            )}
            {reqBob.codigo && (
              <div className="field">
                <label>{loteEsCodigo ? 'Código de bobina (lote)' : 'Código de bobina'}</label>
                <input className="input" value={codBob} onChange={(e) => setCodBob(e.target.value)} placeholder="BAT-315-001" maxLength={MAX_LOTE} autoCapitalize="characters" />
              </div>
            )}
          </div>
          {errBob && <div className="error-msg" style={{ textAlign: 'left' }}>{errBob}</div>}
        </div>
      )}

      {/* v2.70: lote de la pieza (obligatorio para finalizar si el artículo maneja lote en SAP). */}
      {reqLote && !loteEsCodigo && (tarea.estado === 'en_proceso' || tarea.estado === 'pausada') && (
        <div className="bobinado-box">
          <div className="field">
            <label>N° de lote de la pieza que fabricaste (obligatorio para finalizar)</label>
            <input className="input" value={lote} maxLength={MAX_LOTE}
              onChange={(e) => { setLote(e.target.value); if (errLote) setErrLote('') }}
              placeholder="Ej. L-2026-045" autoCapitalize="characters" />
          </div>
          {errLote && <div className="error-msg" style={{ textAlign: 'left' }}>{errLote}</div>}
        </div>
      )}
      {tarea.loteProducido && tarea.estado === 'finalizada' && (
        <div className="meta" style={{ marginBottom: 10 }}>Lote: <strong>{tarea.loteProducido}</strong></div>
      )}

      {/* Datos de bobinado registrados (tarea finalizada) */}
      {reqBob && tarea.estado === 'finalizada' && tarea.datosBobinado && (
        <div className="meta" style={{ marginBottom: 10 }}>
          Bobinado:
          {tarea.datosBobinado.diametroInternoMm != null && <> Ø int <strong>{tarea.datosBobinado.diametroInternoMm}mm</strong> ·</>}
          {tarea.datosBobinado.diametroExternoMm != null && <> Ø ext <strong>{tarea.datosBobinado.diametroExternoMm}mm</strong> ·</>}
          {tarea.datosBobinado.codigoBobina && <> Cod. <strong>{tarea.datosBobinado.codigoBobina}</strong></>}
        </div>
      )}

      {/* v1.40: recuperacion POR TAREA y FRACCIONAL (30/60 min). El boton abre un
          modal tactil; una vez elegido, muestra feedback (borde verde) y un ✕ para
          cancelar. Solo mientras la tarea esta abierta. */}
      {/* v2.43: desde el 1/11/2026 no existe más la recuperación diaria
          (comunicado de RRHH). El botón desaparece; lo ya cargado antes de esa
          fecha se sigue respetando en los cálculos de esos días. */}
      {recuperacionDiariaVigente() && (tarea.estado === 'en_proceso' || tarea.estado === 'pausada') && (() => {
        const recup = minutosRecupTarea(tarea)
        const txtRecup = recup === 60 ? 'Recuperando 1h' : recup === 30 ? 'Recuperando 30m' : recup > 0 ? `Recuperando ${recup}m` : ''
        return (
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <button
              className="btn btn-bloque"
              style={{
                flex: 1, justifyContent: 'space-between',
                border: recup > 0 ? '2px solid var(--estado-fin)' : undefined,
                color: recup > 0 ? 'var(--estado-fin)' : undefined,
                fontWeight: recup > 0 ? 700 : undefined,
              }}
              onClick={() => setModalRecup(true)}
            >
              <span>⏱ {recup > 0 ? txtRecup : 'Habilitar hora recup.'}</span>
              <span className="rol-badge">{recup > 0 ? '✓' : '＋'}</span>
            </button>
            {recup > 0 && (
              <button className="btn btn-rojo" title="Cancelar recuperación" onClick={() => void setRecup(0)}>✕</button>
            )}
          </div>
        )
      })()}

      {/* Modal: cuánto tiempo se queda a recuperar (táctil) */}
      {modalRecup && recuperacionDiariaVigente() && (
        <div className="modal-overlay" onClick={() => setModalRecup(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="section-title" style={{ marginTop: 0 }}>¿Cuánto tiempo te quedás a recuperar?</div>
            <div className="meta" style={{ marginBottom: 16 }}>Se suma a tu salida base ({new Date().getDay() === 5 ? '15:00' : '16:00'} hs) solo en ESTA tarea.</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <button className="btn btn-primary btn-bloque" style={{ padding: '18px', fontSize: '1.15rem' }} onClick={() => void setRecup(30)}>＋ 30 minutos</button>
              <button className="btn btn-primary btn-bloque" style={{ padding: '18px', fontSize: '1.15rem' }} onClick={() => void setRecup(60)}>＋ 1 hora</button>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <button className="btn" onClick={() => setModalRecup(false)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {/* Acciones segun estado */}
      <div className="row-actions">
        {tarea.estado === 'pendiente' && (
          <button className={'btn btn-bloque' + (esperando ? '' : ' btn-primary')} disabled={consultando} onClick={() => void pedirIniciar()}>
            {!esperando ? '▶ Iniciar tarea' : enPreparacion ? '🚚 Logística está preparando los materiales' : '⏳ Esperando materiales de Logística'}
          </button>
        )}
        {tarea.estado === 'en_proceso' && (
          <>
            <button className="btn btn-naranja" style={{ flex: 1 }} onClick={() => setModal(true)}>⏸ Registrar parada</button>
            <button className="btn btn-verde" style={{ flex: 1 }} onClick={() => setConfirmar('finalizar')}>✓ Finalizar</button>
          </>
        )}
        {tarea.estado === 'pausada' && (
          <button className="btn btn-verde btn-bloque" onClick={() => setConfirmar('reanudar')}>▶ Reanudar para continuar</button>
        )}
        {tarea.estado === 'finalizada' && (
          <div className="meta">
            Ejecutado en <strong>{fmtDur(ejecutado)}</strong> ·{' '}
            {tarea.calidadOk === false
              ? <span style={{ color: 'var(--rojo)' }}>Calidad: defecto ({tarea.defecto})</span>
              : <span style={{ color: 'var(--estado-fin)' }}>Calidad OK</span>}
          </div>
        )}
        {etapaBobina && (
          <div className="card" style={{ flexBasis: '100%', margin: '6px 0 0', borderLeft: `5px solid ${nTarjetas >= cantidadTarea(tarea) ? 'var(--estado-fin)' : 'var(--naranja)'}` }}>
            <div className="meta" style={{ fontWeight: 700 }}>
              {nTarjetas >= cantidadTarea(tarea) ? '✓' : '⚠'} Identificación de bobina ({etapaBobina.toUpperCase()}): {nTarjetas} de {cantidadTarea(tarea)} cargada(s)
            </div>
            <button className={'btn ' + (nTarjetas >= cantidadTarea(tarea) ? '' : 'btn-primary')} style={{ marginTop: 6, minHeight: 44 }} onClick={() => setVerTarjeta(true)}>
              {nTarjetas >= cantidadTarea(tarea) ? 'Ver / cargar otra' : 'Completar tarjeta de bobina'}
            </button>
          </div>
        )}
      </div>

      {/* v2.87: lo que no hace falta para trabajar queda a un toque. */}
      <details className="ver-mas">
        <summary>Ver más</summary>
        <div className="meta">
          {/* v1.3: el "Tiempo estandar" NO se muestra al operario (evita que regule el ritmo
              para "cumplir" el tiempo exacto). Solo visible en dashboards de encargado/planificador. */}
          {sector.nombre}{comp ? ` · Modelo ${tarea.modelo}` : ''} · Prioridad <strong>{tarea.prioridad}</strong>
          {tarea.inicioReal && <> · Inicio <strong>{fechaCorta(tarea.inicioReal)} {hhmm(tarea.inicioReal)}</strong></>}
          {tarea.finReal && <> · Fin <strong>{fechaCorta(tarea.finReal)} {hhmm(tarea.finReal)}</strong></>}
          {totalParada > 0 && <> · Paradas <strong>{fmtDur(totalParada)}</strong></>}
        </div>
        {/* v2.57: qué materiales lleva la tarea y cuánto (receta de SAP × cantidad). */}
        <MaterialesTarea tarea={tarea} />
      </details>

      {/* v2.38: plano del semielaborado, incrustado al pie de la tarjeta. En la
          tarea que se está trabajando se abre solo; en las pendientes y
          finalizadas queda detrás de un botón para no bajar todos los planos
          de la cola a la vez. Sin semielaborado (reparación, prototipo) no se
          muestra nada. */}
      {!tarea.esPrototipo && (
        <VisorPlano
          componenteCodigo={tarea.componenteCodigo}
          autoCargar={tarea.estado === 'en_proceso' || tarea.estado === 'pausada'}
          ocultarSinPlano
        />
      )}

      {/* v2.45: elegir la causa ya no pausa la tarea: primero se confirma. */}
      {modal && (
        <ModalParada
          sectorId={tarea.sectorId}
          onConfirm={(causa, obs) => { setModal(false); setParadaPendiente({ causa, obs }) }}
          onCancel={() => setModal(false)}
        />
      )}

      {paradaPendiente && (
        <ConfirmarAccion
          titulo="¿Iniciar la parada?"
          detalle={<>{detallePieza}<div style={{ marginTop: 8 }}>Motivo: <strong>{causaLabel(paradaPendiente.causa)}</strong></div></>}
          textoSi="Sí, pausar" tono="naranja"
          onSi={() => { const p = paradaPendiente; setParadaPendiente(null); void confirmarParada(p.causa, p.obs) }}
          onNo={() => setParadaPendiente(null)}
        />
      )}

      {confirmar === 'iniciar' && (
        <ConfirmarAccion
          titulo="¿Iniciar esta tarea?"
          detalle={detallePieza}
          textoSi="Sí, iniciar" tono="primary"
          onSi={() => { setConfirmar(null); void iniciar() }}
          onNo={() => setConfirmar(null)}
        />
      )}

      {confirmar === 'reanudar' && (
        <ConfirmarAccion
          titulo="¿Reanudar la tarea?"
          detalle={<>{detallePieza}{paradaAbierta && (
            <div style={{ marginTop: 8 }}>
              Se cierra la parada: <strong>{causaLabel(paradaAbierta.causa)}</strong> (desde las {hhmm(paradaAbierta.inicio)})
            </div>
          )}</>}
          textoSi="Sí, reanudar" tono="verde"
          onSi={() => { setConfirmar(null); void reanudar() }}
          onNo={() => setConfirmar(null)}
        />
      )}

      {verTarjeta && <ModalTarjetaOperario tarea={tarea} onCerrar={() => setVerTarjeta(false)} />}

      {checklist && (
        <ChecklistCalidad
          formularioId={checklist.formularioId}
          elegirHerreria={checklist.elegirHerreria}
          constructivo={constructivoDe(descripcionSemiTarea(tarea), tarea.modelo)}
          sugeridos={lotesPA}
          encabezado={detallePieza}
          quien={`Colaborador: ${responsable ?? usuario?.nombre ?? ''}`}
          textoGuardar="Guardar y finalizar"
          onGuardar={guardarChecklist}
          onCancelar={() => setChecklist(null)}
        />
      )}

      {calidadSimple && (
        <PreguntaCalidad
          detalle={detallePieza}
          onOk={() => { const c = calidadSimple; setCalidadSimple(null); void cerrarTarea(true, undefined, c.datosBobinado, c.loteProducido) }}
          onDefecto={(texto) => { const c = calidadSimple; setCalidadSimple(null); void cerrarTarea(false, texto, c.datosBobinado, c.loteProducido) }}
          onVolver={() => setCalidadSimple(null)}
        />
      )}

      {confirmar === 'finalizar' && (
        <ConfirmarAccion
          titulo="¿Finalizar esta tarea?"
          detalle={<>{detallePieza}<div className="meta" style={{ marginTop: 8 }}>Después se pregunta el control de calidad.</div></>}
          textoSi="Sí, finalizar" tono="verde"
          onSi={() => { setConfirmar(null); void finalizar() }}
          onNo={() => setConfirmar(null)}
        />
      )}
    </div>
  )
}
