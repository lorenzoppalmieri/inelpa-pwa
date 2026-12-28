// ============================================================
// Modelo de dominio - INELPA PWA
// Disenado para mapear 1:1 con SAP Business One via Service Layer.
// (ver src/sap/sapMapping.ts)
// ============================================================

// v1.62: roles del modulo de mantenimiento (jefe/planificador y tecnicos).
// v2.39: 'diseno' = oficina de Diseño (Martín Brusa). Ve Producción y SGO en
// solo lectura y administra los planos de los semielaborados.
export type Rol = 'operario' | 'encargado' | 'planificador' | 'logistica' | 'laboratorio' | 'sgo' | 'mantenimiento' | 'mant_tecnico' | 'diseno'

export type LineaProduccion = 'distribucion' | 'rural' | 'general'

// Material del bobinado (obligatorio al crear la orden de fabricacion).
export type MaterialBobina = 'cobre' | 'aluminio'
export const MATERIALES: { id: MaterialBobina; label: string }[] = [
  { id: 'cobre', label: 'Cobre' },
  { id: 'aluminio', label: 'Aluminio' },
]
export function materialLabel(m?: MaterialBobina): string {
  return MATERIALES.find((x) => x.id === m)?.label ?? '-'
}

// Catalogo de modelos de transformador (relevamiento de planta, doc 2026-06).
// En produccion este listado se alimenta del maestro de articulos (OITM) de SAP B1.
// Prefijos: TTD=trifasico distribucion, TMR=monofasico rural, TBR=bifasico rural,
// TTR=trifasico rural, TAM=autotransformador. Formato "POTENCIA/TENSION(kV)".
export const MODELOS_TRANSFORMADOR: string[] = [
  'TTD 16/13', 'TTD 25/13', 'TTD 40/13', 'TTD 63/13', 'TTD 100/13', 'TTD 125/13',
  'TTD 160/13', 'TTD 200/13', 'TTD 250/13', 'TTD 315/13', 'TTD 400/13', 'TTD 500/13',
  'TTD 630/13', 'TTD 800/13', 'TTD 1000/13', 'TTD 1500/13', 'TTD 1600/13', 'TTD 2000/13',
  'TTD 16/33', 'TTD 25/33', 'TTD 40/33', 'TTD 63/33', 'TTD 100/33', 'TTD 125/33',
  'TTD 160/33', 'TTD 200/33', 'TTD 250/33', 'TTD 315/33', 'TTD 400/33', 'TTD 500/33',
  'TTD 630/33', 'TTD 800/33', 'TTD 1000/33',
  'TMR 3/7', 'TMR 5/7', 'TMR 10/7', 'TMR 16/7', 'TMR 25/7', 'TMR 40/7', 'TMR 63/7',
  'TMR 5/19', 'TMR 10/19', 'TMR 16/19', 'TMR 25/19', 'TMR 40/19', 'TMR 63/19',
  'TBR 5/13', 'TBR 10/13', 'TBR 16/13', 'TBR 25/13', 'TBR 40/13', 'TBR 63/13', 'TBR 75/13', 'TBR 100/13',
  'TBR 5/33', 'TBR 10/33', 'TBR 16/33', 'TBR 25/33', 'TBR 40/33',
  'TTR 10/13', 'TTR 16/13', 'TTR 25/13', 'TTR 40/13', 'TTR 63/13',
  'TTR 5/33', 'TTR 10/33', 'TTR 25/33', 'TTR 16/33', 'TTR 40/33', 'TTR 63/33',
  'TAM 80/13', 'TAM 250/13',
]

// Linea inferida desde el prefijo del modelo (TMR/TBR/TTR = rural; TTD = distribucion).
export function lineaDesdeModelo(modelo: string): LineaProduccion {
  const p = modelo.trim().slice(0, 3).toUpperCase()
  if (p === 'TMR' || p === 'TBR' || p === 'TTR') return 'rural'
  if (p === 'TTD') return 'distribucion'
  return 'general'
}

// v1.41: "articulo" especial PROTOTIPO. El planificador crea una OF con este
// modelo (sin semielaborado del catalogo) y le asigna tareas a distintas areas,
// todas bajo el nombre "PROTOTIPO". No exige elegir componente por sector.
export const MODELO_PROTOTIPO = 'PROTOTIPO'
export function esOrdenPrototipo(o?: { modelo?: string } | null): boolean {
  return (o?.modelo ?? '') === MODELO_PROTOTIPO
}

// Los 13 sectores productivos relevados en planta.
export type SectorId =
  | 'corte_conformado'
  | 'soldadura_dist'
  | 'soldadura_rural'
  | 'lavado_pintura'
  | 'bob_dist_at'
  | 'bob_dist_bt'
  | 'bob_rural_at'
  | 'bob_rural_bt'
  | 'montaje_pa_dist'
  | 'montaje_po_dist'
  | 'montaje_pa_rural'
  | 'montaje_po_rural'
  | 'laboratorio'

export interface Sector {
  id: SectorId
  nombre: string
  linea: LineaProduccion
  supervisor: string
  operarios: number
}

// ============================================================
// MAQUINAS / BOX / LINEAS (capacidad instalada).
// v1.2: las tareas se asignan a una ESTACION DE TRABAJO (maquina, box, linea
// o estacion), no a un colaborador. El operario elige su estacion al ingresar
// y recibe la cola de tareas de esa estacion.
// ============================================================
export type TipoEstacion = 'maquina' | 'box' | 'linea' | 'estacion'

export interface Maquina {
  id: string
  nombre: string           // ej "Maquina 01", "Box 3", "Linea Montaje PA"
  sectorId: SectorId
  tipo: TipoEstacion
  activo: boolean
}

export const TIPO_ESTACION_LABEL: Record<TipoEstacion, string> = {
  maquina: 'Maquina', box: 'Box', linea: 'Linea', estacion: 'Estacion',
}

// Capacidad instalada por sector (relevamiento gerencia 2026-06).
// Si 'nombres' esta presente, se usan esos nombres fijos; si no, se numeran 1..cantidad.
interface CapacidadSectorDef {
  sectorId: SectorId
  tipo: TipoEstacion
  cantidad: number
  prefijo: string          // ej "Maquina", "Box", "Linea PA"
  nombres?: string[]       // nombres fijos (ej estaciones de corte y conformado)
}

// v1.14: BOBINADO = un solo POOL de 30 maquinas que sirven cualquier formato
// (rural/distribucion, AT/BT). Se generan aparte (ver generarMaquinas).
export const BOBINADO_SECTORES: SectorId[] = ['bob_dist_at', 'bob_dist_bt', 'bob_rural_at', 'bob_rural_bt']
export const BOBINADO_POOL_SECTOR: SectorId = 'bob_dist_at' // sector "hogar" nominal del pool
export const BOBINADO_POOL_CANTIDAD = 30

export function esSectorBobinado(s: SectorId): boolean { return BOBINADO_SECTORES.includes(s) }

// Una maquina sirve a un sector si es el suyo, o si AMBOS son de bobinado
// (las 30 bobinadoras son intercambiables para cualquier formato).
export function maquinaSirveSector(m: { sectorId: SectorId }, sectorId: SectorId): boolean {
  return m.sectorId === sectorId || (esSectorBobinado(m.sectorId) && esSectorBobinado(sectorId))
}

export const CAPACIDAD_SECTOR: CapacidadSectorDef[] = [
  // (bobinado ya no va aca: es un pool unico de 30, ver generarMaquinas)
  { sectorId: 'soldadura_dist', tipo: 'box', cantidad: 5, prefijo: 'Box' },
  { sectorId: 'soldadura_rural', tipo: 'box', cantidad: 1, prefijo: 'Box' },
  { sectorId: 'montaje_pa_dist', tipo: 'linea', cantidad: 1, prefijo: 'Linea Montaje PA' },
  { sectorId: 'montaje_po_dist', tipo: 'linea', cantidad: 1, prefijo: 'Linea Montaje PO' },
  { sectorId: 'montaje_pa_rural', tipo: 'linea', cantidad: 1, prefijo: 'Linea Montaje PA' },
  { sectorId: 'montaje_po_rural', tipo: 'linea', cantidad: 1, prefijo: 'Linea Montaje PO' },
  { sectorId: 'laboratorio', tipo: 'estacion', cantidad: 1, prefijo: 'Laboratorio' },
  { sectorId: 'corte_conformado', tipo: 'estacion', cantidad: 3, prefijo: 'Estacion',
    nombres: ['Plegadora', 'Corte Laser', 'Conf. Accesorios'] },
  { sectorId: 'lavado_pintura', tipo: 'estacion', cantidad: 1, prefijo: 'Pintura' },
]

// Genera el catalogo completo de estaciones de trabajo (para sembrar en IndexedDB).
export function generarMaquinas(): Maquina[] {
  const out: Maquina[] = []
  // Pool unico de bobinado: 30 bobinadoras intercambiables (cualquier formato).
  for (let i = 1; i <= BOBINADO_POOL_CANTIDAD; i++) {
    const nn = String(i).padStart(2, '0')
    out.push({ id: `m_bob_${nn}`, nombre: `Bobinadora ${nn}`, sectorId: BOBINADO_POOL_SECTOR, tipo: 'maquina', activo: true })
  }
  // Resto de sectores (capacidad fija por sector).
  for (const c of CAPACIDAD_SECTOR) {
    for (let i = 0; i < c.cantidad; i++) {
      const usaNombre = c.nombres?.[i]
      const slug = usaNombre
        ? usaNombre.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
        : String(i + 1).padStart(2, '0')
      const nombre = usaNombre ?? (c.cantidad === 1 ? c.prefijo : `${c.prefijo} ${String(i + 1).padStart(2, '0')}`)
      out.push({ id: `m_${c.sectorId}_${slug}`, nombre, sectorId: c.sectorId, tipo: c.tipo, activo: true })
    }
  }
  return out
}

export interface Usuario {
  id: string
  nombre: string
  usuario: string          // login
  // En produccion NO se guarda el password en claro: se almacena hash (bcrypt/argon2)
  // verificado contra el backend o Supabase Auth. Aqui hay un hash demo para modo offline.
  passwordHash: string
  rol: Rol
  // Sectores que el usuario ve/gestiona. Operario suele tener 1; encargado N; planificador todos.
  sectores: SectorId[]
  // v1.3: grupo de la nomina real de planta (ver doc "operarios"). Determina el filtrado
  // de colaboradores en la asignacion. Los grupos que alimentan las 4 sub-etapas de Herreria
  // llevan grupoNomina = 'herreria'. Ej: 'herreria' | 'bobinado_dist' | 'montaje_rural' | ...
  grupoNomina?: GrupoNomina
  activo: boolean
}

// v1.3: grupos de la nomina real de planta (documento "operarios" por sector matriz).
export type GrupoNomina =
  | 'herreria'
  | 'bobinado_dist'
  | 'bobinado_rural'
  | 'montaje_dist'
  | 'montaje_rural'
  | 'carpinteria'
  | 'corte_aislacion'
  | 'pintura'

export type EstadoTarea = 'pendiente' | 'en_proceso' | 'pausada' | 'finalizada'

// v1.2: la planta maneja ~40 causas de demora y la lista sigue creciendo, asi
// que CausaParada es un slug (string) cuyo catalogo vive en CAUSAS_PARADA mas
// abajo. Para sumar causas: agregar una linea en CAUSAS_PARADA (id, label,
// categoria, codigo). El UI (ModalParada) se arma solo: agrupa por categoria
// y trae buscador, sin tocar componentes.
export type CausaParada = string

// v1.88: se suma 'laboratorio'. Montaje espera al LABORATORIO (ensayo, prueba de
// tension), no un material: meterlo en 'logistica' le generaba al pañol un pedido
// que no puede resolver, y en 'calidad' habria abierto una NO CONFORMIDAD en SGO
// por cada parada (ver noConformidadDesdeParada). Es una demora de flujo, no un
// defecto: el trafo no tiene nada mal.
export type CategoriaParada = 'material' | 'logistica' | 'maquina' | 'personal' | 'calidad' | 'laboratorio' | 'no_productiva' | 'otra'

export interface Parada {
  id: string
  tareaId: string
  causa: CausaParada
  inicio: string           // ISO timestamp
  fin?: string             // ISO timestamp (undefined = parada en curso)
  observacion?: string
  // v1.91: el planificador decidio que esta parada de CALIDAD no amerita abrir
  // una no conformidad en SGO. Deja de reclamarla en "Detalle por tarea", pero
  // NO se borra: queda el motivo y el autor, porque ante una auditoria hay que
  // poder explicar por que se descarto. Es reversible.
  ncDescartada?: boolean
  ncDescartadaPor?: string
  ncDescartadaEn?: string
  ncMotivoDescarte?: string
  // v2.12: esta parada la genero un CORTE DE LUZ cargado por planificacion, no
  // el operario. Es una parada VIRTUAL: no esta guardada en la tarea, se deriva
  // del registro de cortes cada vez que se calcula. Sirve para poder mostrarla
  // distinto y para que nadie intente editarla desde la tablet.
  corteLuzId?: string
}

// Datos tecnicos capturados en los sectores de bobinado antes de finalizar.
//  - Bobinado BT (Distribucion/Rural): diametro interno + externo + codigo de bobina.
//  - Bobinado AT (Distribucion/Rural): diametro externo + codigo de bobina.
export interface DatosBobinado {
  diametroInternoMm?: number
  diametroExternoMm?: number
  codigoBobina?: string
}

// Una tarea = una operacion de un sector sobre una orden de produccion,
// asignada a una ESTACION DE TRABAJO (maquina/box/linea) para la semana corriente.
// v1.8: una tarea puede ser de fabricacion (orden estandar) o una reparacion
// (corregir errores no detectados a tiempo). La reparacion NO cuenta como tiempo
// productivo y queda EXCLUIDA del OEE (igual que el almuerzo: no penaliza).
export type TipoTarea = 'fabricacion' | 'reparacion'

export interface Tarea {
  id: string
  tipo?: TipoTarea         // v1.8: default 'fabricacion'
  ordenId?: string         // v1.8: opcional (una reparacion puede no tener orden)
  sectorId: SectorId
  maquinaId: string        // estacion de trabajo asignada (v1.2; reemplaza la asignacion por colaborador)
  operarioId?: string      // colaborador que EJECUTA (se estampa al iniciar; trazabilidad y KPIs)
  modelo: string           // modelo de transformador / bobina
  fase?: string            // mono / bifasico / trifasico (relevante en bobinado)
  nroTransformador?: string
  semana: string           // ISO week, ej "2026-W24". MUTABLE: se recalcula desde
                           // `inicioPlanificado` al crear, editar y arrastrar en el Gantt.
  // ============================================================
  // v2.23 — SEMANA OBJETIVO: LA FOTO QUE NO SE TOCA.
  //
  // `semana` no sirve para medir cumplimiento porque se REESCRIBE cada vez que
  // la planificadora mueve la tarea. Si una bobina de la semana 38 se pasa a la
  // 39, desaparece del objetivo de la 38 y el colaborador queda 7/7 cuando en
  // realidad le faltaron 3. El objetivo se achicaba solo con cada demora.
  //
  // `semanaObjetivo` se escribe UNA VEZ, al crear la tarea, y no se toca nunca
  // mas: ni al editar, ni al arrastrar, ni al reasignar. Es lo que le exigieron
  // a esa semana, y el historial tiene que poder decirlo un año despues.
  //
  // El auto-shift del Gantt no la afecta porque `programar()` es puro display y
  // no escribe en la base — eso ya estaba bien y no se toca.
  //
  // Opcional por compatibilidad: las tareas anteriores a v2.23 no la tienen y el
  // SQL de migracion las rellena con `semana`. Ver FECHA_CORTE_OBJETIVOS.
  // ============================================================
  semanaObjetivo?: string  // ISO week congelada al crear. NUNCA actualizar.
  // v2.88: PRIMERA fecha planificada. La fija la base (trigger) y no cambia al
  // reprogramar. La app solo la LEE. Sin la columna (SQL v2.88) queda undefined.
  inicioPlanificadoOriginal?: string
  prioridad: number        // 1 = mas alta
  estado: EstadoTarea
  tiempoEstandarMin: number // tiempo estandar de la operacion (min). v2.55: TOTAL de la tarea (por unidad × cantidad)
  // v2.55: unidades del semielaborado que cubre la tarea (una OF de SAP de 100
  // bobinas se reparte entre estaciones). Sin valor = 1, como todas las
  // anteriores. Leer SIEMPRE con `cantidadTarea(t)` de lib/saldoOF.
  cantidad?: number
  // v2.70: lote que el operario le asignó a la pieza fabricada (lo pide al
  // finalizar si el artículo maneja lote en SAP; ver lib/loteProducido).
  loteProducido?: string
  // v1.5: semielaborado (componente del catalogo maestro) que produce esta tarea,
  // segun el sector. Ej. en Bobinado Dist A.T. se designa la bobina AT del modelo.
  componenteCodigo?: string  // = ComponenteSemielaborado.codigo (ItemCode SAP)
  // v1.6: habilita la franja de recuperacion (16-17 Lun-Jue / 15-16 Vie) como
  // tiempo productivo PARA ESTA TAREA. Si false, el dia cierra estricto a las
  // 16:00 / 15:00 a efectos del tiempo neto.
  // v1.40: legacy — se conserva por compatibilidad. La cantidad exacta vive ahora
  // en minutosRecuperacion (true equivale a 60 min).
  activaHoraRecuperacion?: boolean
  // v1.40: minutos EXACTOS de recuperacion que el operario decide quedarse en ESTA
  // tarea (0 / 30 / 60). Extiende el cierre base (16:00 L-J, 15:00 Vie) en esa
  // cantidad, con tope de 60 min (17:00 / 16:00). Reemplaza al booleano.
  minutosRecuperacion?: number
  // v1.6: tiempo PRODUCTIVO NETO real (min), calculado al finalizar descontando
  // noches, fines de semana y almuerzo. Base de KPIs/OEE (no la resta cruda).
  duracionEfectivaMin?: number
  inicioPlanificado?: string // dia+hora planificado de arranque (ISO); base del Gantt (v1.4)
  // v1.46: instante EXACTO en que el planificador asignó la tarea (ISO). Es la
  // base del orden FIFO en la tablet del colaborador: la primera que le mandaron
  // queda arriba. NO se toca nunca al editar la tarea (por eso el orden es estable).
  creada?: string
  inicioReal?: string      // timestamp al pasar a en_proceso
  finReal?: string         // timestamp al pasar a finalizada
  calidadOk?: boolean      // resultado del control de calidad
  defecto?: string         // defecto/rechazo encontrado
  paradas: Parada[]
  datosBobinado?: DatosBobinado // solo sectores de bobinado
  cliente?: string             // v1.38: cliente (o vacío = Stock). Lo carga el planificador en Montaje PO; viaja al laboratorio/despacho.
  notas?: string
  // v1.18: PROTOTIPO de prueba (sin semielaborado definido). El detalle del
  // prototipo va en `notas`. Se puede planificar para cualquier colaborador/sector.
  esPrototipo?: boolean
  // v2.13: tarea que ORIGINÓ a esta. Hoy la usa el puente Montaje PA -> PO.
  //
  // POR QUE EXISTE ESTA COLUMNA. La primera version derivaba el id de la PO del
  // id de la PA (`po_<uuid>`) para garantizar que dos clics no duplicaran. Pero
  // `tareas.id` en Supabase es UUID: `po_550e8400-...` no es un UUID valido, el
  // servidor lo rechazaba, y como Dexie si lo aceptaba la tarea aparecia un rato
  // y despues desaparecia al recargar de la nube. Ahora el id es un UUID normal
  // y el vinculo vive aca, que ademas es mejor dato: se puede saber de que parte
  // activa salio cada parte operativa.
  origenTareaId?: string
}

// ============================================================
// v1.46: CLAVE DE ORDEN FIFO de una tarea (cola del colaborador).
// Devuelve el instante de ASIGNACION. Cae en cascada para tareas viejas que
// todavia no tienen `creada`: usa el arranque planificado y, si tampoco esta,
// manda la tarea al final. Nunca usa campos que cambien al editar (updated_at),
// para que corregir una observacion NO reordene la lista del operario.
// ============================================================
export function claveFifoTarea(t: Tarea): string {
  return t.creada ?? t.inicioPlanificado ?? '9999'
}

// Comparador FIFO estable: por antiguedad de asignacion y, ante empate exacto,
// por id (desempate deterministico -> el orden nunca "baila" entre renders).
export function compararFifo(a: Tarea, b: Tarea): number {
  const ka = claveFifoTarea(a), kb = claveFifoTarea(b)
  if (ka !== kb) return ka < kb ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

// v1.40: minutos de recuperacion efectivos de una tarea. Usa el campo nuevo
// (minutosRecuperacion) y cae al booleano legacy (activaHoraRecuperacion = 60 min)
// para tareas viejas. 0 = no se queda a recuperar.
export function minutosRecupTarea(t: { minutosRecuperacion?: number; activaHoraRecuperacion?: boolean }): number {
  if (t.minutosRecuperacion != null) return t.minutosRecuperacion
  return t.activaHoraRecuperacion ? 60 : 0
}

// Etiqueta a mostrar para el semielaborado de una tarea (Gantt, tarjetas, KPIs).
// Para prototipos muestra "PROTOTIPO · <nota>"; si no, la descripcion del
// componente (compDescripcion, resuelta por el que llama) o el modelo como fallback.
export function nombreSemielaborado(t: Tarea, compDescripcion?: string): string {
  if (t.esPrototipo) return `🧪 PROTOTIPO${t.notas ? ` · ${t.notas}` : ''}`
  // v2.56: el modelo antes que el código. En una tarea de OF de SAP cuyo
  // artículo no está en el catálogo viejo, `modelo` es el ItemName (legible);
  // el código suelto (PARDIS0000122) no le dice nada al operario.
  return compDescripcion ?? (t.modelo || t.componenteCodigo || '—')
}

// ============================================================
// v2.57 — LÍNEA DE RECETA DE SAP (espejo de la vista v_receta_materiales).
// `cantidad` es POR UNIDAD del artículo padre: los materiales de una tarea son
// cantidad × cantidad de la tarea (lib/materiales). Solo lectura: la
// transferencia de materiales se hace en SAP.
// ============================================================
export interface LineaReceta {
  id: string               // `${parentCode}|${childCode}|${ocurrencia}`
  parentCode: string       // ItemCode del artículo que se fabrica
  childCode: string        // ItemCode del material
  ocurrencia: number
  linea: number            // posición en la receta de SAP
  cantidad: number         // por unidad del padre
  uom?: string             // Unidad, Kilogramos, Metros, Litros...
  childName?: string       // vacío si SAP todavía no mandó ese artículo
  esSemielaborado: boolean // el material tiene receta propia (sale de otra OF)
  // v2.72: método de emisión en SAP. 'M' = manual (se emite antes del recibo),
  // 'B' = automático (SAP lo consume al recibir). undefined = no informado.
  metodoEmision?: 'M' | 'B'
}

// ============================================================
// v2.58 — PREPARACIÓN Y ENTREGA DE MATERIALES (una por tarea, id = tarea.id).
// Sin registro = Por preparar. Registro operativo de la entrega física en
// planta; el movimiento de stock sigue siendo la transferencia de SAP.
// ============================================================
// v2.70: artículo de una OF de SAP vigente (espejo de v_articulos_sap_vigentes).
export interface ArticuloSap {
  id: string               // ItemCode
  nombre: string
  tipo?: string            // PT | SE | MP
  uom?: string
  manejaLote: boolean
}

// v2.93: componente de emisión manual con lote (lo lee el worker de la OF en SAP).
export interface ComponenteConLote {
  itemCode: string
  nombre?: string
  porUnidad: number
  uom?: string
  /** Tiene receta propia (semielaborado). Solo informativo: todos los carga logística. */
  semi: boolean
}
export interface OfComponentes {
  id: string               // DocEntry de la OF
  lineas: ComponenteConLote[]
}
export interface LoteUsado { lote: string; cantidad: number }
/** Lotes consumidos de un componente en una tarea. id = `${tareaId}|${itemCode}` */
export interface LotesConsumo {
  id: string
  tareaId: string
  itemCode: string
  lotes: LoteUsado[]
  cargadoPor?: string
  // v2.95: en qué quedó la emisión en SAP. Lo escribe la base; la PWA no lo manda.
  sapEstado?: 'pendiente' | 'enviando' | 'ok' | 'error' | 'bloqueado' | 'incierto' | 'descartado'
  sapDocNum?: number
  sapMensaje?: string
  actualizado: string
}

export type EstadoPreparacion = 'en_preparacion' | 'entregado'
export interface PreparacionMaterial {
  id: string                  // = tarea.id
  estado: EstadoPreparacion
  responsable?: string        // quién del equipo de logística
  registradoPor?: string      // usuario que tocó el botón
  preparandoEn?: string
  entregadoEn?: string
  unidadesEntregadas?: number // unidades de la tarea que cubrió la entrega
  actualizado: string
}

export interface OrdenProduccion {
  id: string               // mapea a Orden de Fabricacion SAP
  nroOrden: string
  nroContrato?: string     // Orden de venta SAP
  modelo: string           // valor de MODELOS_TRANSFORMADOR
  material: MaterialBobina // v1.2: cobre / aluminio (obligatorio)
  linea: LineaProduccion
  cantidad: number
  fechaEntrega: string
  creada?: string          // ISO: alta de la OF (para ordenar de más reciente a más antigua)
  // v2.53: datos de SAP (solo lectura). Los escribe el endpoint sap-ordenes; el
  // front los muestra pero NUNCA los manda de vuelta (ordenToRow no los incluye).
  // En una base sin la v2.40 corrida llegan vacíos y no pasa nada.
  origen?: 'pwa' | 'sap'
  sapDocEntry?: number     // clave de SAP (DocEntry)
  sapDocNum?: string       // número visible de la OF en SAP
  sapParentDocEntry?: number // OF del transformador, si es la de un semielaborado
  itemCode?: string        // ItemCode SAP del artículo a fabricar
  // v2.74: unidad de medida de la OF en SAP (Unidad, Kilogramos, Metros...).
  // Si no es "unidad" (o la cantidad trae decimales), se reparte con decimales.
  sapUom?: string
}

// Producto semielaborado (ej. bobina terminada antes del montaje).
// En SAP B1 vive como Articulo (OITM) con su lista de materiales/arbol (OITT/ITT1).
// La app mantiene una copia/cache local sincronizada desde SAP (ver sapMapping.ts).
export type EstadoSemielaborado = 'en_proceso' | 'disponible' | 'consumido'
export interface Semielaborado {
  id: string
  codigo: string           // = ItemCode (OITM) cuando viene de SAP
  descripcion: string      // = ItemName (OITM)
  sectorOrigen: SectorId   // sector que lo produce (ej. bobinado)
  modelo: string           // modelo de transformador al que pertenece
  fase?: string
  tareaOrigenId?: string   // tarea que lo genero (trazabilidad)
  ordenDestinoId?: string  // orden que lo consume
  estado: EstadoSemielaborado
  tiempoEstimadoMin?: number // v1.2: tiempo estimado de fabricacion (min)
  sapItemCode?: string     // codigo del articulo en SAP B1 (OITM)
  actualizado: string
}

// ============================================================
// CATALOGO MAESTRO (v1.5) — modelos de transformador + componentes.
// Origen: maestro de articulos SAP B1 (OITM) export 'SEMIELABORADOS.xlsx'.
// Es data ESTATICA/maestra: se siembra en Dexie y Supabase y no se muta en planta.
// (Distinto de 'Semielaborado', que es la instancia productiva con estado/trazabilidad.)
// ============================================================
export type CategoriaComponente =
  | 'bobina_at' | 'bobina_bt' | 'prensayugo' | 'parte_activa'
  | 'herreria_cuba' | 'herreria_tapa' | 'herreria_tanque' | 'accesorio' | 'otro'

export const CATEGORIA_COMPONENTE_LABEL: Record<CategoriaComponente, string> = {
  bobina_at: 'Bobina A.T.',
  bobina_bt: 'Bobina B.T.',
  prensayugo: 'Prensayugo / corte',
  parte_activa: 'Parte activa',
  herreria_cuba: 'Cuba (herreria)',
  herreria_tapa: 'Tapa (herreria)',
  herreria_tanque: 'Tanque (herreria)',
  accesorio: 'Accesorio',
  otro: 'Otro',
}

// Modelo de transformador (= Articulo OITM, grupo "MODELO DE TRANSFORMADOR").
export interface ModeloTransformador {
  codigo: string                 // = ItemCode (OITM)
  nombre: string                 // = ItemName (ej "TTD 16/13 - Tanque Expansion - Monoposte - Cobre")
  linea: LineaProduccion
  fase: 'monofasico' | 'bifasico' | 'trifasico'
  material: MaterialBobina | null
  potencia: number | null
  tension: number | null
  montaje: string | null
  tanque: string | null
  componentes: string[]          // BOM: codigos de ComponenteSemielaborado asociados
}

// Componente / semielaborado maestro (= Articulo OITM componente del arbol OITT).
export interface ComponenteSemielaborado {
  codigo: string                 // = ItemCode (OITM)
  descripcion: string            // = ItemName
  categoria: CategoriaComponente
  sectorId: SectorId | null      // sector productivo de la PWA que lo fabrica
  nivel: 'AT' | 'BT' | null
  linea: LineaProduccion | null
  fase: string | null
  material: MaterialBobina | null
  potencia: number | null
  tension: number | null
}

// ============================================================
// ANDON (v1.10) — objetivos mensuales de produccion por area + premios.
// El planificador configura la cantidad objetivo por area cada mes.
// ============================================================
export type AndonAreaId =
  | 'montaje_dist' | 'montaje_rural'
  | 'bob_dist_at' | 'bob_dist_bt' | 'bob_rural_at' | 'bob_rural_bt'
  | 'herreria_dist' | 'herreria_rural'

export interface Objetivo {
  id: string            // `${periodo}_${area}`  (ej "2026-06_montaje_dist")
  periodo: string       // 'YYYY-MM' (mes del objetivo; se resetea cada mes)
  area: AndonAreaId
  cantidad: number      // unidades objetivo de la empresa para ese mes/area
  actualizado: string
}

// Mes calendario local en formato 'YYYY-MM'.
export function periodoMensual(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

// ============================================================
// TIEMPOS ESTANDAR DINAMICOS (v1.24) — repositorio de tiempos estimados que se
// afina con la mediana de los tiempos reales (asistente de mejora continua).
// Regla de negocio (agrupamiento):
//   - Bobinado: el estandar depende de MODELO + MAQUINA (automatica vs manual).
//   - Montaje (y demas sectores manuales): depende SOLO del MODELO (maquina NULL).
// La clave (id) codifica esa regla para que sea deterministica.
// ============================================================
export interface TiempoEstandar {
  id: string             // clave de agrupamiento: `${area}||${modelo}` (+ `||${maquinaId}` en bobinado)
  area: AreaDemora       // 'bobinado' | 'montaje' | 'herreria' | ...
  modelo: string         // modelo del transformador (o de la bobina)
  maquinaId?: string     // SOLO bobinado; NULL/undefined en montaje y manuales
  minutos: number        // tiempo estandar vigente (min)
  actualizado: string    // ISO de la ultima actualizacion
}

// ============================================================
// MODELO BASE — la fase NO distingue un estandar  (v2.20)
//
// Las tres bobinas de un trifasico son codigos distintos en SAP
// (BOBALT0000151 / 152 / 153) y sus descripciones terminan en F1, F2 y F3. Pero
// bobinar la fase 1, la 2 o la 3 lleva EXACTAMENTE lo mismo: el diseño del
// transformador no cambia entre fases.
//
// Agrupar por codigo partia la muestra en tres y daba tres sugerencias
// distintas para el mismo trabajo — y cada una con un tercio de los datos, que
// es justo lo que hace inestable a una mediana. Con las tres juntas, 15 bobinas
// producidas son 15 muestras y no tres grupos de cinco.
//
// Se limpia solo el marcador de fase. El resto de la descripcion (potencia,
// tension, AT/BT, material, linea, forma) SI distingue y se conserva entero.
//
// OJO CON LA POSICION: el marcador NO va al final. En el maestro de SAP la fase
// va en el MEDIO, entre la tension y el material:
//
//     Bobina AT Distribucion Trifasica Cuadrado 63/33 F1 Al
//                                              ^^^^
//
// La primera version de esta funcion anclaba la expresion a `$` y por lo tanto
// no limpiaba absolutamente nada — el agrupamiento seguia partido en tres y el
// bug quedaba igual. Lo agarro el test contra el catalogo real.
//
// Se verifico en catalogoComponentes.json que el token F1/F2/F3 aparece
// UNICAMENTE en descripciones de bobinas: cubas, tapas, tanques, partes activas
// y prensayugos no lo usan. Por eso es seguro sacarlo en cualquier posicion.
// El borde de palabra evita comerse un "F4" o un "F10" si algun dia existieran.
// ============================================================
const RE_FASE = /\s*[-–·]?\s*\b(?:F\s?[123]|FASE\s?[123])\b/gi

/** Descripcion del semielaborado sin el marcador de fase, para agrupar. */
export function modeloBase(desc: string): string {
  return (desc ?? '')
    .replace(RE_FASE, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// v2.50: fase de una bobina leída de la descripción del semielaborado (mismo
// marcador que limpia `modeloBase`). Sirve para el filtro de fase del listado de
// Planificación: 15 bobinas terminadas no son 5 juegos si se hicieron F1, F1, F2…
// Devuelve undefined si la descripción no tiene fase (cubas, tapas, PA, etc.).
const RE_FASE_UNICA = /\b(?:F\s?|FASE\s?)([123])\b/i
export type FaseBobina = 'F1' | 'F2' | 'F3'
export function faseBobina(desc?: string): FaseBobina | undefined {
  const m = RE_FASE_UNICA.exec(desc ?? '')
  return m ? (`F${m[1]}` as FaseBobina) : undefined
}

// Clave deterministica de agrupamiento de estandares segun la regla bifurcada.
//   - Bobinado: BOBINA (semielaborado, SIN la fase) + MAQUINA. El tiempo depende
//     del modelo de bobina y de si la maquina es automatica o manual.
//   - Montaje y demas manuales: SECTOR (operacion) + MODELO -> PA, PO, dist y
//     rural quedan como estandares SEPARADOS (tienen tiempos distintos).
//
// OJO: este id es la PK de `tiempos_estandar` Y la clave con la que
// PlanificacionView busca el estandar aprendido. Los dos lados tienen que usar
// esta misma funcion: si el modal agrupa de una forma y el planificador busca de
// otra, se aprueban estandares que despues nunca se aplican.
//
// `descripcionComponente` es la descripcion del semielaborado (la resuelve quien
// llama, que es el que tiene el catalogo a mano; meter el catalogo aca haria un
// import circular). Si no viene, se cae al codigo — peor agrupado, pero
// deterministico.
export function claveEstandar(
  sectorId: SectorId,
  modelo: string,
  maquinaId?: string,
  componenteCodigo?: string,
  descripcionComponente?: string,
): string {
  if (areaDemora(sectorId) !== 'bobinado') return `${sectorId}||${modeloBase(modelo)}`
  const base = descripcionComponente ? modeloBase(descripcionComponente) : (componenteCodigo || modelo)
  return `bobinado||${base}||${maquinaId ?? ''}`
}

// ============================================================
// TAREAS LOGISTICAS (v1.12) — organizador de pedidos de abastecimiento.
// Giuliano crea la tarea y asigna un responsable; el equipo la marca finalizada.
// El tiempo de resolucion = finalizada - creada (cuando se dio la orden).
// Entidad propia, separada de las tareas de produccion.
// ============================================================
export type PrioridadLog = 'alta' | 'media' | 'baja'
export const PRIORIDADES_LOG: { id: PrioridadLog; label: string }[] = [
  { id: 'alta', label: 'Alta' },
  { id: 'media', label: 'Media' },
  { id: 'baja', label: 'Baja' },
]
// Equipo de logistica (responsables asignables). No son cuentas de login.
// v2.71: es solo el RESPALDO. El equipo real vive en la tabla logistica_personal
// y lo edita Lorenzo; ver src/logistica/personal.ts (rosterLogistica).
export const RESPONSABLES_LOGISTICA: string[] = [
  'Guillermo', 'Maximiliano', 'Juan', 'Lucas', 'Enzo', 'Orlando',
]

export interface TareaLogistica {
  id: string
  origen?: 'logistica' | 'despacho'  // v1.36: separa las tareas de Giuliano (logística) de las de Melany (despacho). undefined = logística.
  titulo: string
  detalle?: string
  responsable: string            // legacy / fallback de visualizacion (join de responsables); '' = sin asignar
  responsables?: string[]        // lista de colaboradores asignados (0 = sin asignar, la toma cualquiera)
  prioridad: PrioridadLog
  fechaProgramada?: string       // 'YYYY-MM-DD': día en que se puede empezar (default hoy)
  estimadoMin?: number           // tiempo estimado por el encargado (min); alimenta real vs estimado
  estado: 'pendiente' | 'en_curso' | 'pausada' | 'bloqueada' | 'finalizada'
  creada: string                 // ISO: cuando Giuliano dio la orden
  creadaPor?: string             // usuario que la creo
  iniciada?: string              // ISO: cuando el colaborador la arranco
  iniciadaPor?: string           // usuario que la inicio
  pausadaEn?: string             // ISO: inicio de la pausa/bloqueo vigente (pausada o bloqueada)
  minutosPausada?: number        // minutos de pausa/bloqueo acumulados (cerrados)
  bloqueoMotivo?: string         // causa del bloqueo VIGENTE (solo si estado === 'bloqueada')
  bloqueos?: BloqueoLog[]        // historial de bloqueos (causa + duración) para analítica
  finalizada?: string            // ISO al completar
  finalizadaPor?: string         // usuario que la completo
  notaCierre?: string            // nota del operario al confirmar el cierre (real vs estimado)
  // v1.39: recurrencia. Si la tarea nació de una plantilla, guarda el vínculo + el día.
  plantillaId?: string           // id de la PlantillaRecurrente que la generó
  fechaInstancia?: string        // 'YYYY-MM-DD' del día que representa esta instancia
}

// Un evento de bloqueo registrado (para el Pareto de tiempo perdido por causa).
export interface BloqueoLog {
  motivo: string
  inicio: string                 // ISO
  fin?: string                   // ISO (undefined mientras sigue bloqueada)
}

// Causas típicas de bloqueo de una tarea logística (el operario elige una).
export const MOTIVOS_BLOQUEO_LOG: string[] = [
  'Falta de material', 'Máquina/equipo averiado', 'Falta de herramienta',
  'Esperando indicación', 'Acceso/lugar ocupado', 'Otro',
]

// v1.82 — TIEMPO MUERTO POR REAPERTURA.
// Si una tarea se finaliza y después se reabre, las horas que pasaron en el
// medio NO son trabajo: nadie estuvo haciendo nada. Antes se borraba `finalizada`
// y el tiempo activo volvía a medirse desde el inicio hasta AHORA, así que ese
// hueco se sumaba como si se hubiera trabajado.
//
// Se registra como un bloqueo cerrado con este motivo reservado. Se usa la
// columna `bloqueos` que YA existe (jsonb) en vez de crear una nueva: una
// columna sin migrar hace fallar el upsert entero y la tarea se pierde.
//
// NO es elegible por el operario (no está en MOTIVOS_BLOQUEO_LOG) y queda FUERA
// del Pareto de cuellos de botella: no es una traba de planta a corregir.
export const MOTIVO_REAPERTURA_LOG = 'Reapertura (tiempo muerto)'

/** ¿Este bloqueo descuenta tiempo pero NO entra al ranking de causas? */
export function esBloqueoNoComputable(motivo: string): boolean {
  return motivo === MOTIVO_REAPERTURA_LOG
}

/** Cuántas veces se reabrió una tarea (para mostrarlo en la tarjeta). */
export function vecesReabierta(t: TareaLogistica): number {
  return (t.bloqueos ?? []).filter((b) => esBloqueoNoComputable(b.motivo)).length
}

// Lista de colaboradores asignados a una tarea logistica. Usa el array nuevo
// (responsables) y cae al campo legacy (responsable) para tareas viejas.
export function responsablesDe(t: TareaLogistica): string[] {
  if (t.responsables && t.responsables.length) return t.responsables
  return t.responsable ? [t.responsable] : []
}

// ============================================================
// TAREAS RECURRENTES / REPETITIVAS (v1.39) — Giuliano automatiza rutinas del pañol.
// Una PLANTILLA guarda la definición (qué tarea, para quién, qué días). Las tareas
// que el operario ve son INSTANCIAS normales (TareaLogistica con plantillaId +
// fechaInstancia). Anti-spam: solo se genera la instancia del día actual, y la
// siguiente recién cuando la anterior se finalizó (ver lib/recurrencia.ts).
// ============================================================
// Días de la semana con getDay() de JS: 0=Dom .. 6=Sáb. El orden L→D es de display.
export const DIAS_SEMANA: { dow: number; corta: string; larga: string }[] = [
  { dow: 1, corta: 'L', larga: 'Lunes' },
  { dow: 2, corta: 'M', larga: 'Martes' },
  { dow: 3, corta: 'M', larga: 'Miércoles' },
  { dow: 4, corta: 'J', larga: 'Jueves' },
  { dow: 5, corta: 'V', larga: 'Viernes' },
  { dow: 6, corta: 'S', larga: 'Sábado' },
  { dow: 0, corta: 'D', larga: 'Domingo' },
]

export interface PlantillaRecurrente {
  id: string
  origen?: 'logistica' | 'despacho'  // igual que TareaLogistica; undefined = logística
  titulo: string
  detalle?: string
  responsables?: string[]        // colaboradores asignados (0 = sin asignar)
  prioridad: PrioridadLog
  estimadoMin?: number
  dias: number[]                 // días getDay() en los que se repite (1=Lun..0=Dom)
  hora?: string                  // 'HH:MM' informativo (hora de arranque sugerida)
  activa: boolean                // false = pausada (no genera instancias)
  salteos?: string[]             // 'YYYY-MM-DD' que NO deben generarse (feriados / excepciones)
  // v1.42: candado de generación. Último día ('YYYY-MM-DD') para el que esta
  // plantilla ya disparó su instancia. Si es >= hoy, el motor NO genera nada,
  // aunque la instancia de hoy ya esté finalizada o haya sido borrada.
  ultimaGeneracion?: string
  creada: string                 // ISO
  creadaPor?: string
}

// Etiqueta corta de los días activos de una plantilla, en orden L→D (p.ej. "L·M·V").
export function diasLabel(dias: number[]): string {
  return DIAS_SEMANA.filter((d) => dias.includes(d.dow)).map((d) => d.corta).join('·')
}

// ============================================================
// DESPACHO Y EMBALAJE (v1.27) — sector de Melany: seguimiento de cada
// transformador desde que ingresa al stock hasta que se entrega al cliente.
// Entidad propia (DespachoTrafo). Fase 1: nucleo + estados + tiempos de embalaje
// + checklist de liberacion (bloquea el despacho) + log de demoras + ficha unica.
// ============================================================
// v1.44: se suma 'en_deposito'. Un trafo embalado no siempre sale directo al
// cliente: puede quedar guardado en un depósito por tiempo indefinido y recién
// después despacharse. Flujo completo:
//   esperando_embalaje -> embalando (↔ demorado) -> embalado
//     -> despachado -> entregado            (sale directo)
//     -> en_deposito -> despachado -> entregado   (pasa por depósito)
export type EstadoDespacho = 'esperando_embalaje' | 'embalando' | 'demorado' | 'embalado' | 'en_deposito' | 'despachado' | 'entregado'
export const ESTADOS_DESPACHO: { id: EstadoDespacho; label: string; color: string }[] = [
  { id: 'esperando_embalaje', label: 'Esperando embalaje', color: 'var(--texto-tenue)' },
  { id: 'embalando', label: 'Embalando', color: 'var(--estado-proceso)' },
  { id: 'demorado', label: 'Demorado', color: 'var(--rojo)' },
  { id: 'embalado', label: 'Embalado', color: 'var(--azul-claro)' },
  { id: 'en_deposito', label: 'En depósito', color: 'var(--violeta, #8b5cf6)' },
  { id: 'despachado', label: 'Despachado', color: 'var(--naranja)' },
  { id: 'entregado', label: 'Entregado', color: 'var(--estado-fin)' },
]
export function estadoDespachoLabel(e: EstadoDespacho): string {
  return ESTADOS_DESPACHO.find((x) => x.id === e)?.label ?? e
}

// Colaboradoras del sector despacho (operarias del embalaje). No son cuentas de login.
export const RESPONSABLES_DESPACHO: string[] = ['Eugenia Suarez', 'Maribel Oggero']

// Ubicaciones físicas donde se realiza el embalaje (obligatorio al finalizar).
export const UBICACIONES_DESPACHO: string[] = ['INELPA', 'Depósito 25 de Mayo', 'CERDAN']

// ------------------------------------------------------------
// v1.44: DEPÓSITOS donde puede quedar guardado un trafo ya embalado.
// v1.45: "Lorenzatti" ES la planta — son el mismo lugar, así que se unificaron
// bajo ese nombre. Un trafo embalado que todavía no salió está en Lorenzatti y
// se guarda SIN `deposito` (la planta es la ubicación por defecto); los otros
// dos son depósitos externos y sí se marcan explícitamente.
// ------------------------------------------------------------
export const DEPOSITO_PLANTA = 'Lorenzatti'
export const DEPOSITOS_EXTERNOS: string[] = ['Cerdán', '25 de Mayo']
export const DEPOSITOS: string[] = [DEPOSITO_PLANTA, ...DEPOSITOS_EXTERNOS]

// Un movimiento entre depósitos (para saber desde cuándo está donde está).
export interface MovimientoDeposito {
  deposito: string               // destino del movimiento
  desde?: string                 // depósito de origen (undefined = primera salida de planta)
  fecha: string                  // ISO
  usuario?: string
  nota?: string
}

// ¿Dónde está físicamente el trafo hoy? Solo tiene sentido antes del despacho.
// Un embalado sin depósito asignado se cuenta en planta.
export function depositoActual(d: DespachoTrafo): string | undefined {
  if (d.estado === 'en_deposito' || d.estado === 'embalado') return d.deposito ?? DEPOSITO_PLANTA
  return undefined
}
// ¿El trafo forma parte del stock guardado? (embalado o en depósito, sin despachar)
export function enStock(d: DespachoTrafo): boolean {
  return d.estado === 'embalado' || d.estado === 'en_deposito'
}

// ============================================================
// LABORATORIO (v1.37) — puente entre el fin de producción (Montaje PO) y despacho.
// Al finalizar una tarea de Montaje PO se crea automáticamente una TareaLaboratorio
// "pendiente". El laboratorista corre los ensayos y al finalizar el sistema rutea:
//  - todo lo ensayado aprobado -> crea el despacho (DespachoTrafo).
//  - algún ensayo rechazado    -> retrabajo (avisa al planificador) + comentario.
// ============================================================
// v1.80: 'anulada' = ficha sacada de la cola por el super admin (trafo desfasado,
// duplicado o cargado por error). NO se borra la fila: queda con motivo, autor y
// fecha para poder explicar por que ese trafo terminado no tiene ensayo. Es
// reversible (se puede restaurar a 'pendiente').
export type EstadoLab = 'pendiente' | 'en_ensayo' | 'finalizada' | 'anulada'
export type EnsayoEstado = 'sin' | 'aprobado' | 'rechazado'

// Protocolo de ensayos (opcionales: los trafos chicos no llevan todos).
export const ENSAYOS_LAB: { key: string; label: string }[] = [
  { key: 'perdidas_vacio', label: 'Pérdidas en vacío' },
  { key: 'perdida_cc', label: 'Pérdida en cortocircuito' },
  { key: 'relacion', label: 'Medición de relación de transformación' },
  { key: 'res_arrollamiento', label: 'Medición de resistencia de arrollamiento' },
  { key: 'res_aislamiento', label: 'Medición de resistencia de aislamiento' },
  { key: 'tension_aplicada', label: 'Tensión aplicada' },
  { key: 'tension_inducida', label: 'Tensión inducida' },
  { key: 'calentamiento', label: 'Calentamiento' },
]

// v1.99: de dónde salen las resistencias de arrollamiento cargadas.
export type OrigenResistencia = 'medido' | 'copiado'

// ============================================================
// v1.82 — MEDICIONES DEL ENSAYO DE PERDIDAS.
// Se guarda como un unico JSON en la columna `mediciones` de `laboratorio`.
// Incluye las ENTRADAS (lo que tipeo el laboratorista) y los RESULTADOS
// congelados: si mañana se corrige el catalogo de datos tecnicos, el protocolo
// ya emitido no puede cambiar solo. Las formulas viven en lib/ensayoPerdidas.ts.
// ============================================================
export interface MedicionesEnsayo {
  nf?: 1 | 3
  material?: MaterialBobina
  // ---- v1.99: identidad del espécimen dentro del REGISTRO GENERAL ----
  // La versión de diseño es la clave con la que Diseño compara la evolución de
  // un mismo modelo (ucc, P0, Pcc) y con la que el laboratorista busca
  // resistencias medidas en máquinas equivalentes. Sin esto el registro no se
  // puede filtrar, así que es OBLIGATORIA para guardar el ensayo.
  versionDiseno?: string
  /** Observaciones que dejó Bobinado sobre esta máquina (ej. "vueltas dudosas"). */
  obsBobinado?: string
  /** Observación / defecto / falla por ensayo. Clave = key de ENSAYOS_LAB. */
  observaciones?: Record<string, string>
  tRef?: number                    // temperatura de referencia T, en °C
  pinsO?: number                   // potencia de instrumentos en vacio, en VA
  pinsCC?: number                  // idem cortocircuito, en VA
  vacio?: {
    arrollamiento: 'alta' | 'baja'
    conexion: 'Y' | 'D'
    p0m?: number; i0m?: number; um?: number
    /**
     * v1.101: corriente de vacío POR FASE. El documento pide que en un trifásico
     * se pueda cargar por fase o un promedio de las tres. `i0m` sigue siendo el
     * promedio (es lo que usa el motor de cálculo); estas tres son el detalle.
     *
     * Antes existían en la planilla del protocolo pero NO se guardaban: se
     * promediaban al vuelo y las tres lecturas se perdían. El desbalance entre
     * fases es justamente lo que delata un problema de núcleo.
     */
    iU?: number; iV?: number; iW?: number
  }
  cc?: {
    arrollamiento: 'alta' | 'baja'
    conexion: 'Y' | 'D'
    pccm?: number; im?: number; um?: number; tcc?: number; tR?: number
    rUV?: number; rVW?: number; rWU?: number; rUN?: number
    rUn?: number; rVn?: number; rWn?: number
    // v1.99: la resistencia de arrollamiento NO siempre se mide sobre la máquina
    // bajo ensayo, pero hace falta para calcular las pérdidas en carga. Cuando se
    // copia de otra unidad hay que decirlo: el buscador de resistencias solo
    // puede ofrecer valores efectivamente MEDIDOS, o se propagaría una copia de
    // una copia y el registro dejaría de servirle a Diseño.
    origenResistencias?: OrigenResistencia
    /** Sólo si origenResistencias === 'copiado'. De qué unidad se tomaron. */
    copiadaDe?: { registroId?: string; nroFabricacion?: string; fecha?: string }
  }
  /** v1.99: pérdidas totales y rendimiento de la máquina. */
  eficiencia?: { factorCarga?: number; temp?: number; rendimientoPct?: number }
  resultados?: {
    p0?: number; i0?: number; ioPct?: number
    pcc?: number; pj?: number; ps?: number; pccRef?: number
    ucc?: number; uccPct?: number; urccPct?: number; uxccPct?: number
    pTotal?: number
    /**
     * v1.101: pérdidas Joule a temperatura de referencia, separadas por
     * arrollamiento (Pj1 = primario/AT, Pj2 = secundario/BT), y las Skin a esa
     * misma temperatura. El motor ya las calculaba; sólo se guardaba la suma,
     * así que el desglose se perdía al cerrar la pantalla.
     */
    pj1?: number; pj2?: number; psRef?: number
    /** Potencia de consumo de los instrumentos, en VA, tal como se usó. */
    pinsO?: number; pinsCC?: number
  }
  // ---- v1.83: resto del PROTOCOLO DE ENSAYO (RPH 8.6/03 V03) ----
  // Secciones que no dependen del motor de perdidas pero salen en la misma hoja.
  cabecera?: {
    nroFabricacion?: string; oc?: string; anio?: number
    norma?: string; refrigeracion?: string; liquido?: string; lote?: string
    masaKg?: number; frecuencia?: number; conmutacion?: string
    grupoConexion?: string; arrollamientos?: string; fases?: string
  }
  /** 1. Relacion de transformacion: 5 posiciones del conmutador x 3 fases. */
  relacion?: { tensionNominal?: number; relDivisor?: number; medidas?: (number | null)[][] }
  /**
   * 3. Resistencia de aislamiento: 3 tiempos x 3 combinaciones.
   *
   * v1.100: el documento separa lo INDISPENSABLE de lo adicional. Obligatorios
   * son la temperatura de la máquina y un valor mínimo medido para cada una de
   * las tres combinaciones (`minAtbt`/`minAtMasa`/`minBtMasa`). Los valores a
   * 30/60/600 s (`atbt`/`atMasa`/`btMasa`) y el RAD/IP son opcionales.
   *
   * Los campos viejos se conservan tal cual para no romper los protocolos ya
   * cargados en la v1.83 ni la planilla que los lee.
   */
  aislamiento?: {
    tiempos?: number[]; tensionKV?: number; temp?: number
    atbt?: (string | null)[]; atMasa?: (string | null)[]; btMasa?: (string | null)[]
    // --- v1.100: mínimos obligatorios, en MΩ ---
    minAtbt?: number; minAtMasa?: number; minBtMasa?: number
    // --- v1.100: RAD (R60/R30) e IP (R600/R60), opcionales ---
    radAtbt?: number; radAtMasa?: number; radBtMasa?: number
    ipAtbt?: number; ipAtMasa?: number; ipBtMasa?: number
  }
  /** 5b. Verificacion a 1,05 Un (relacion Io(1,05)/Io). */
  vacio105?: { tension?: number; corriente?: number }
  /**
   * 6. Tensión aplicada. Se hace sobre AT y sobre BT.
   * v1.100: el documento pide, además de la tensión, la CORRIENTE DEMANDADA
   * durante el ensayo (en mA) y si el ensayo fue satisfactorio. La corriente es
   * el dato que delata una aislación en camino de fallar aunque aguante.
   */
  aplicada?: {
    atKV?: number; btKV?: number; tiempoS?: number; frecuencia?: number
    atMA?: number; btMA?: number
    atOk?: boolean; btOk?: boolean
  }
  /**
   * 7. Tensión inducida.
   * v1.100: `tensionV` es la tensión eficaz aplicada al arrollamiento bajo
   * ensayo, en V, que es como la pide el documento. `atKV`/`btKV` quedan por
   * compatibilidad con la planilla del protocolo ya cargada.
   */
  inducida?: {
    atKV?: number; btKV?: number; tiempoS?: number; frecuencia?: number
    tensionV?: number; ok?: boolean
  }
  /** 8. Estanqueidad en frio. */
  estanqueidad?: { presionKPa?: number; tiempoH?: number }
  /** 9. Espesor de pintura y conclusion. */
  pintura?: { espesorUm?: string }
  conclusion?: string
  guardadoEn?: string
  guardadoPor?: string
}

// ============================================================
// v1.99 — PROTOCOLO DEL CLIENTE, SEPARADO DEL REGISTRO REAL.
//
// Criterio general que bajó Laboratorio: el protocolo es un DOCUMENTO CON
// DESTINO AL CLIENTE, no un registro de valores reales. A veces existe el
// protocolo antes de que se hayan corrido los ensayos, y a veces el valor que
// va al papel no es exactamente el medido. Eso tiene que poder pasar sin
// ensuciar la fuente de verdad.
//
// Hasta la v1.83 el protocolo escribía sobre `mediciones`: tocar un número en
// la vista del cliente PISABA la medición real. Desde la v1.99 el protocolo
// guarda acá y sólo acá.
//
// `snapshot` es la MISMA forma que `mediciones`, pero es la copia que se va a
// imprimir. Mientras no exista, el protocolo se abre precargado con los valores
// reales; en cuanto el laboratorista guarda, queda esta copia y a partir de ahí
// el documento tiene vida propia. "Restaurar valores reales" borra el snapshot
// y el protocolo vuelve a espejar el registro.
//
// Se guarda una copia entera y no sólo los campos pisados a propósito: un
// protocolo que ya se le mandó al cliente no puede cambiarle un número solo
// porque tres meses después se corrigió el catálogo de datos técnicos.
// ============================================================
export interface ProtocoloCliente {
  snapshot?: MedicionesEnsayo
  guardadoEn?: string
  guardadoPor?: string
  /** ISO de la última exportación a PDF, si se registró. */
  emitidoEn?: string
}

/** Campos del protocolo que quedaron distintos del valor realmente medido. */
export function diferenciasConRegistro(t: TareaLaboratorio): string[] {
  const s = t.protocolo?.snapshot
  const m = t.mediciones
  if (!s || !m) return []
  const comparables: [string, number | undefined, number | undefined][] = [
    ['Pérdidas en vacío P0', s.resultados?.p0, m.resultados?.p0],
    ['Corriente de vacío io%', s.resultados?.ioPct, m.resultados?.ioPct],
    ['Pérdidas en carga Pcc', s.resultados?.pccRef, m.resultados?.pccRef],
    ['Tensión de cortocircuito ucc%', s.resultados?.uccPct, m.resultados?.uccPct],
    ['Pérdidas totales', s.resultados?.pTotal, m.resultados?.pTotal],
  ]
  return comparables
    .filter(([, a, b]) => a !== undefined && b !== undefined && Math.abs(a - b) > 1e-6)
    .map(([label]) => label)
}

export interface TareaLaboratorio {
  id: string
  modelo: string
  cliente?: string
  nroSerie?: string              // editable por el laboratorista si llegó vacío
  ot?: string
  linea?: LineaProduccion
  ordenId?: string               // orden de producción de origen (referencia)
  tareaOrigenId?: string         // tarea de Montaje PO que la generó (para dedup)
  estado: EstadoLab
  ensayos?: Record<string, EnsayoEstado>   // key de ENSAYOS_LAB -> estado
  comentario?: string            // observación / posible solución (retrabajo)
  resultado?: 'aprobado' | 'retrabajo'     // set al finalizar
  retrabajoResuelto?: boolean    // el planificador ya lo replanificó/atendió
  // v1.47: PROTOCOLO DE ENSAYO (PDF). Solo se guarda la RUTA en Supabase Storage
  // (bucket privado 'protocolos'); el archivo NO viaja a la base ni a las tablets.
  // Es OBLIGATORIO para liberar el trafo a despacho cuando aprueba los ensayos.
  protocoloPath?: string
  protocoloNombre?: string       // nombre original del archivo (para mostrar)
  protocoloSubido?: string       // ISO de la carga
  // v1.48: auditoría de reaperturas. Una ficha finalizada queda en SOLO LECTURA;
  // para volver a tocarla hay que reabrirla explícitamente y queda registrado.
  reaperturas?: { en: string; por?: string }[]
  // v1.82: mediciones del ENSAYO DE PERDIDAS (vacio + cortocircuito). Antes el
  // panel solo hacia console.log y no se guardaba nada.
  // v1.99: esto es el REGISTRO REAL. Nunca lo escribe la vista de protocolo.
  mediciones?: MedicionesEnsayo
  // v1.99: retoques hechos sobre el documento que se le entrega al cliente.
  // Viven aparte para que editar el papel no altere lo que se midió.
  protocolo?: ProtocoloCliente
  // v1.80: auditoria de anulacion. Solo se completan cuando estado === 'anulada'.
  anuladaEn?: string
  anuladaPor?: string
  motivoAnulacion?: string
  creada: string
  creadaPor?: string
  finalizada?: string
  finalizadaPor?: string
}

// Estado de un ensayo (default 'sin').
// v1.48: id DETERMINÍSTICO del despacho que libera un ensayo. Al ser derivado del
// id del ensayo, re-finalizar escribe SIEMPRE la misma fila (upsert) en vez de
// crear un despacho nuevo. Es el mismo patrón anti-duplicado que usan las tareas
// recurrentes. Funciona offline, sin depender de una transacción del servidor.
export function idDespachoDeLab(laboratorioId: string): string {
  return `desp_${laboratorioId}`
}

export function estadoEnsayo(t: TareaLaboratorio, key: string): EnsayoEstado {
  return t.ensayos?.[key] ?? 'sin'
}
// ¿Algún ensayo quedó rechazado? -> va a retrabajo, no a despacho.
export function tieneRechazo(t: TareaLaboratorio): boolean {
  return ENSAYOS_LAB.some((e) => estadoEnsayo(t, e.key) === 'rechazado')
}

// Causas frecuentes de demora en despacho (relevamiento Melany, seccion 5).
// v1.45: se suman capacitación, almuerzo y falta de chapa identificatoria.
// 'Otro' va último a propósito: es el cajón de sastre del selector.
export const MOTIVOS_DEMORA_DESPACHO: string[] = [
  'Espera puente grúa', 'Falta de materiales (carpintería)', 'Espera ensayo (laboratorio)',
  'Falta de chapa identificatoria (herrería)', 'Capacitación', 'Almuerzo',
  'Retrabajo en despacho', 'Otro',
]

// v1.45: PAUSAS PROGRAMADAS. No son trabajo, así que descuentan del tiempo
// activo de embalaje igual que cualquier demora, pero NO son cuellos de botella:
// quedan fuera del Pareto para que no le tapen el lugar a las trabas reales.
export const DEMORA_ALMUERZO = 'Almuerzo'
export const DEMORAS_PROGRAMADAS: string[] = [DEMORA_ALMUERZO]
export function esDemoraProgramada(causa: string): boolean {
  return DEMORAS_PROGRAMADAS.includes(causa)
}
// Tope en minutos de una causa. El almuerzo dura 30': si alguien se olvida de
// apretar "Reanudar", el excedente no se le descuenta al tiempo de embalaje.
export const TOPES_DEMORA: Record<string, number> = { [DEMORA_ALMUERZO]: 30 }
export function topeDemora(causa: string): number | undefined {
  return TOPES_DEMORA[causa]
}
// Minutos que computa una demora, ya acotados por el tope de su causa.
export function minutosDemoraAcotados(causa: string, minutosCrudos: number): number {
  const tope = topeDemora(causa)
  const m = Math.max(0, minutosCrudos)
  return tope === undefined ? m : Math.min(m, tope)
}

// Un evento de demora registrado (para el Pareto de cuellos de botella de despacho).
export interface DemoraDespacho {
  causa: string
  inicio: string                 // ISO
  fin?: string                   // ISO (undefined mientras sigue demorado)
}

// Items del checklist de liberacion. v1.35: 'fechas' fuera; se agregan
// 'numeroSerie' (OBLIGATORIO) y 'cutColocado' + 'rotulo' (OPCIONALES: no bloquean
// el despacho, pero se marcan en rojo en la ficha si faltan).
export interface ChecklistDespacho {
  pintura: boolean
  limpieza: boolean
  placa: boolean
  accesorios: boolean
  manual: boolean
  etiquetas: boolean
  fotos: boolean
  numeroSerie: boolean
  cutColocado: boolean          // CUT (opcional, según cliente)
  rotulo: boolean               // Rótulo (opcional, según cliente)
}
export const CHECKLIST_DESPACHO_ITEMS: { key: keyof ChecklistDespacho; label: string; opcional?: boolean }[] = [
  { key: 'pintura', label: 'Pintura' }, { key: 'limpieza', label: 'Limpieza' },
  { key: 'placa', label: 'Placa' }, { key: 'accesorios', label: 'Accesorios' },
  { key: 'manual', label: 'Manual' }, { key: 'etiquetas', label: 'Etiquetas' },
  { key: 'fotos', label: 'Fotos' }, { key: 'numeroSerie', label: 'N° Serie' },
  { key: 'cutColocado', label: 'CUT', opcional: true },
  { key: 'rotulo', label: 'Rótulo', opcional: true },
]
// "Completo" = todos los items OBLIGATORIOS marcados (los opcionales no bloquean).
export function checklistCompleto(c?: ChecklistDespacho): boolean {
  return CHECKLIST_DESPACHO_ITEMS.every((i) => i.opcional || !!c?.[i.key])
}
export function checklistFaltantes(c?: ChecklistDespacho): string[] {
  return CHECKLIST_DESPACHO_ITEMS.filter((i) => !i.opcional && !c?.[i.key]).map((i) => i.label)
}

export interface DespachoTrafo {
  id: string
  // --- Datos generales ---
  ot: string                     // orden de trabajo
  cliente: string
  nroSerie: string               // legacy / visualización: join de numerosSerie
  numerosSerie?: string[]        // v1.30: N° de serie de cada trafo del viaje (1+)
  nroInterno?: string            // v1.72: identificación histórica para stock sin serie oficial
  cargados?: string[]            // series ya cargadas al camión (tildadas)
  cut?: string                   // v1.31: N° CUT (solo trafos tipo EPE; opcional)
  // v1.43: descripción completa del modelo heredada de Laboratorio
  // (ej. "TTD 63/33 - Tanque Expansion - Plataforma - Aluminio").
  modelo?: string
  potencia?: string              // ej. "63 kVA / 33 kV"
  tipo?: string                  // variante constructiva (ej. "Tanque Expansion · Plataforma")
  linea: LineaProduccion         // distribucion / rural (los tiempos difieren)
  fechaIngreso: string           // ISO: ingreso del trafo al stock
  // --- Estado del proceso ---
  estado: EstadoDespacho
  // --- Embalaje ---
  operario?: string              // colaboradora que embala
  ubicacionDeposito?: string     // v1.33: dónde se hizo el embalaje (obligatorio al finalizar)
  embalajeInicio?: string        // ISO
  embalajeFin?: string           // ISO
  tipoEmbalaje?: string
  observaciones?: string
  demoraEnCurso?: string         // ISO: inicio de la demora vigente (estado 'demorado')
  minutosDemora?: number         // minutos de demora acumulados (cerrados)
  demoras?: DemoraDespacho[]     // historial de demoras (causa + duracion)
  // v1.48: ensayo de laboratorio que originó este despacho. Es la CLAVE DE
  // IDEMPOTENCIA: un ensayo puede generar UN solo despacho. La base lo respalda
  // con un índice único parcial (ver supabase_despacho_unico_v1.48.sql).
  laboratorioId?: string
  // v1.47: protocolo de ensayo heredado de Laboratorio (ruta en Storage). Melany
  // lo exporta desde acá sin tener que entrar al módulo de laboratorio.
  protocoloPath?: string
  protocoloNombre?: string
  // --- Checklist de liberacion ---
  checklist?: ChecklistDespacho
  // --- v1.44: guardado en depósito (entre el embalaje y el despacho) ---
  deposito?: string              // dónde está guardado hoy (ver DEPOSITOS)
  fechaDeposito?: string         // ISO: ingreso al depósito actual (para la antigüedad)
  movimientos?: MovimientoDeposito[]  // historial de traslados entre depósitos
  // --- Despacho ---
  fechaDespacho?: string         // ISO
  transportista?: string
  patente?: string
  remito?: string
  destino?: string
  // Redespacho (2do transporte, seccion 3)
  redespacho?: boolean
  transportista2?: string
  patente2?: string
  // --- Fotos (v1.29) ---
  fotos?: string[]               // URLs públicas en Supabase Storage
  // v1.46: registro de la limpieza automática. Las fotos de un trafo ya
  // entregado se borran del bucket a los 3 meses para no pagar storage de algo
  // que nadie va a volver a mirar; esta marca deja constancia de que EXISTIERON.
  fotosPurgadas?: { fecha: string; cantidad: number }
  // --- Meta ---
  creada: string
  creadaPor?: string
  entregadaEn?: string           // ISO al marcar entregado
}

// Series del despacho (viaje con 1+ trafos). Usa el array nuevo; cae al campo
// legacy nroSerie (una sola) para los despachos viejos.
export function seriesDespacho(d: DespachoTrafo): string[] {
  if (d.numerosSerie && d.numerosSerie.length) return d.numerosSerie
  return d.nroSerie ? d.nroSerie.split(',').map((s) => s.trim()).filter(Boolean) : []
}

/** Clave comparable de un número de serie: ignora puntos, guiones, espacios y mayúsculas. */
export function normalizarNumeroSerie(serie: string | undefined): string {
  return (serie ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Indica si un despacho ya contiene el número de serie indicado. */
export function despachoTieneSerie(d: DespachoTrafo, serie: string | undefined): boolean {
  const buscada = normalizarNumeroSerie(serie)
  return !!buscada && seriesDespacho(d).some((s) => normalizarNumeroSerie(s) === buscada)
}

// v1.73: ¿el transformador TODAVÍA está en manos de INELPA?
//
// Sirve para decidir si un ensayo aprobado se vincula a un despacho que ya
// existe o crea uno nuevo. Solo cuenta lo que sigue adentro de la planta o de
// un depósito nuestro: una vez que salió al cliente, ese despacho es historia
// cerrada y un ensayo nuevo con la misma serie es OTRA vuelta del ciclo.
//
// El caso que esto arregla: un trafo antiguo de INELPA, fuera de garantía, que
// vuelve como REPARACIÓN de servicio con su número de serie original. Antes el
// match por serie lo enganchaba al despacho de años atrás (estado 'entregado')
// y la unidad reparada nunca aparecía en la cola de embalaje.
export function despachoSigueEnPlanta(d: DespachoTrafo): boolean {
  return d.estado !== 'despachado' && d.estado !== 'entregado'
}

/**
 * Busca la unidad EN PLANTA que ya tiene esa serie (embalada, en proceso o
 * guardada en un depósito). Determinístico: si hubiera más de una, devuelve la
 * de ingreso más reciente, no "la primera que aparezca".
 */
export function buscarDespachoEnPlantaPorSerie(despachos: DespachoTrafo[], serie: string | undefined): DespachoTrafo | undefined {
  const candidatos = despachos.filter((d) => despachoSigueEnPlanta(d) && despachoTieneSerie(d, serie))
  if (candidatos.length <= 1) return candidatos[0]
  return [...candidatos].sort((a, b) => (a.fechaIngreso < b.fechaIngreso ? 1 : -1))[0]
}

/** Despachos YA ENTREGADOS con esa serie (vueltas anteriores del mismo equipo). */
export function despachosEntregadosConSerie(despachos: DespachoTrafo[], serie: string | undefined): DespachoTrafo[] {
  return despachos
    .filter((d) => d.estado === 'entregado' && despachoTieneSerie(d, serie))
    .sort((a, b) => ((a.entregadaEn ?? '') < (b.entregadaEn ?? '') ? 1 : -1))
}

// v1.28 (Fase 3) — umbrales de las alertas automáticas del sector despacho.
export const EMBALAJE_ALERTA_MIN = 120   // embalaje activo "excesivo" (min)
export const LISTO_ALERTA_DIAS = 3       // embalado sin despachar hace + de X días
// v1.73: guardado en un depósito hace demasiado. Es más laxo que el anterior a
// propósito: mandarlo al depósito ES la decisión de dejarlo esperando, así que
// recién a los 2 meses vale la pena preguntarse si el cliente lo va a retirar.
export const DEPOSITO_ALERTA_DIAS = 60

// Flete/viaje interno (traslados a depósito, reacomodo con grúa, etc.) con su
// costo. Base de la estadística de gastos de flete (relevamiento, prioridad 2).
export interface FleteInterno {
  id: string
  fecha: string                  // ISO: día del flete
  concepto: string               // ej. "Traslado a depósito 25 de mayo"
  costo: number                  // ARS
  transportista?: string
  // v1.42: detalle para el drill-down de "Viajes" en Reportes de Despacho.
  cliente?: string               // cliente o destino del viaje
  series?: string[]              // N° de serie / modelo(s) trasladados
  observaciones?: string
  creada: string
  creadaPor?: string
}

// ============================================================
// SOLICITUDES LOGISTICAS (v1.13) — cola de pedidos de material.
// Se enlaza 1:1 con la PARADA de material (id = parada.id). Es la "capa logistica"
// encima de la parada: a quien se asigno y en que estado de entrega esta.
// ============================================================
export type EstadoSolicitudLog = 'pendiente' | 'en_camino' | 'entregado'
export const ESTADOS_SOLICITUD_LOG: { id: EstadoSolicitudLog; label: string; clase: string }[] = [
  { id: 'pendiente', label: 'Pendiente', clase: 'sol-pendiente' },
  { id: 'en_camino', label: 'En camino', clase: 'sol-camino' },
  { id: 'entregado', label: 'Entregado', clase: 'sol-entregado' },
]

export interface SolicitudLogistica {
  id: string                 // = parada.id (1 solicitud por parada de material)
  paradaId: string
  tareaId: string
  asignado?: string          // responsable del equipo de logistica
  estado: EstadoSolicitudLog
  creada: string             // = parada.inicio (cuando el operario pidio material)
  tomadaEn?: string          // paso a 'en_camino'
  entregadaEn?: string       // paso a 'entregado'
  actualizado: string
}

/**
 * v2.16 — Forma canonica de un N° de orden, para comparar sin falsos negativos.
 *
 * "of-2605", "OF-2605" y " OF-2605 " son la MISMA orden para cualquiera que las
 * lea: cual se escribe depende de como la copio del SAP quien la carga. Si se
 * comparan en crudo, el control de duplicados deja pasar las tres.
 *
 * NO se normaliza al GUARDAR: se conserva tal como la escribio el planificador,
 * porque asi es como figura en SAP y hay que poder buscarla igual. Esto es solo
 * para comparar.
 */
export function normalizarNroOrden(n: string): string {
  return n.trim().toUpperCase().replace(/\s+/g, '')
}

// v1.17: feriado / dia no laborable de planta (lo carga el planificador).
// El motor de calendario trata estas fechas como dia cerrado (igual que domingo).
export interface Feriado {
  id: string            // = fecha 'YYYY-MM-DD' (un feriado por dia)
  fecha: string         // 'YYYY-MM-DD' (dia completo, toda la planta)
  descripcion?: string  // ej. "Dia del Trabajador"
  // v2.89: jornada reducida / horario especial. Sin esto (o false) = dia completo cerrado.
  esJornadaReducida?: boolean
  horaDesde?: string    // 'HH:MM'
  horaHasta?: string    // 'HH:MM'
  actualizado: string
}

// ============================================================
// CORTES DE LUZ (v2.12)
//
// Las tablets estan enchufadas a 220 V: cuando se corta la luz se apagan, justo
// cuando el operario tendria que registrar la parada. La demora existe pero
// nadie puede cargarla, y despues aparece como "demora sin justificar" de
// alguien que no hizo nada malo.
//
// El planificador carga el corte cuando vuelve la luz, y el sistema le suma esa
// parada a toda tarea cuyo trabajo lo haya cruzado. La parada NO se escribe
// dentro de la tarea: se deriva al vuelo desde este registro (ver
// `lib/cortesLuz.ts` para el porque).
// ============================================================
export interface CorteLuz {
  id: string
  /** Instante en que se corto (ISO). */
  desde: string
  /** Instante en que volvio (ISO). */
  hasta: string
  /** Sectores afectados enteros. VACIO (y sin operarios) = toda la planta. */
  sectores: SectorId[]
  /**
   * v2.76: personas puntuales afectadas (id de usuario), para cortes que bajan
   * solo algunas máquinas de un sector. Se suman a los sectores enteros.
   * Si `sectores` y `operarios` están vacíos, el corte es de toda la planta.
   */
  operarios?: string[]
  /** Detalle libre: "bajo una fase", "corte programado de la EPE", etc. */
  nota?: string
  cargadoPor: string
  actualizado: string
}

// ============================================================
// AUSENCIAS (v2.04) — un colaborador no vino a trabajar un dia.
//
// Es el equivalente PERSONAL de un feriado: el calendario trata ese dia como
// cerrado, pero solo para las tareas de esa persona. El tiempo de ese dia no
// suma al Tiempo Real ni a las demoras de las tareas que haya dejado en curso.
//
// Solo dia COMPLETO. Las salidas parciales se siguen registrando con la parada
// "Retiro", que ya existe: duplicar el mecanismo llevaria a descontar dos veces
// el mismo rato.
// ============================================================
export type MotivoAusencia =
  | 'enfermedad' | 'licencia' | 'vacaciones' | 'accidente' | 'injustificada' | 'otro'

export const MOTIVOS_AUSENCIA: { id: MotivoAusencia; label: string }[] = [
  { id: 'enfermedad', label: 'Enfermedad' },
  { id: 'licencia', label: 'Licencia' },
  { id: 'vacaciones', label: 'Vacaciones' },
  { id: 'accidente', label: 'Accidente / ART' },
  { id: 'injustificada', label: 'Falta injustificada' },
  { id: 'otro', label: 'Otro' },
]

export function motivoAusenciaLabel(m: MotivoAusencia): string {
  return MOTIVOS_AUSENCIA.find((x) => x.id === m)?.label ?? m
}

export interface Ausencia {
  /** `${usuarioId}_${fecha}` — una sola ausencia por persona y dia. */
  id: string
  usuarioId: string
  fecha: string              // 'YYYY-MM-DD'
  motivo: MotivoAusencia
  nota?: string              // detalle libre (opcional)
  cargadaPor: string         // usuario que la registro (auditoria)
  actualizado: string
  // v2.05: id del PERIODO al que pertenece esta ausencia. Vacaciones, licencia
  // medica o maternidad se cargan como rango y se guardan como una fila POR DIA
  // habil (el motor de calendario razona por dia; un rango obligaria a expandirlo
  // en cada calculo). Este campo las agrupa para mostrarlas y borrarlas juntas.
  // Vacio = ausencia suelta de un solo dia.
  periodoId?: string
}

/** Id determinista: evita dos filas para el mismo dia y persona. */
export function idAusencia(usuarioId: string, fecha: string): string {
  return `${usuarioId}_${fecha}`
}

// ============================================================
// MENSAJES (v1.18) — comunicacion de IDA: el planificador redacta y el
// colaborador/encargado recibe. Con acuse de lectura (MensajeLectura).
// ============================================================
export type MensajeDestinoTipo = 'usuario' | 'sector' | 'rol' | 'todos'
export interface Mensaje {
  id: string
  autorId: string
  autorNombre: string
  texto: string
  destinoTipo: MensajeDestinoTipo
  destinoId?: string    // usuarioId | sectorId | rol; vacio si 'todos'
  creado: string
}
export interface MensajeLectura {
  id: string            // `${mensajeId}_${usuarioId}`
  mensajeId: string
  usuarioId: string
  leidoEn: string
}
// ¿El mensaje va dirigido a este usuario? (para la bandeja del destinatario)
export function mensajeEsPara(m: Mensaje, u: { id: string; rol: Rol; sectores: SectorId[] }): boolean {
  switch (m.destinoTipo) {
    case 'todos': return true
    case 'usuario': return m.destinoId === u.id
    case 'rol': return m.destinoId === u.rol
    case 'sector': return !!m.destinoId && u.sectores.includes(m.destinoId as SectorId)
    default: return false
  }
}

// Cola de sincronizacion: cada cambio offline se encola y se empuja al backend.
export interface SyncOp {
  id: string
  entidad: 'tarea' | 'parada' | 'orden' | 'semielaborado' | 'objetivo' | 'tarea_logistica' | 'solicitud_logistica' | 'preparacion_material' | 'feriado' | 'ausencia' | 'corte_luz' | 'mensaje' | 'mensaje_lectura' | 'estandar' | 'despacho' | 'flete' | 'laboratorio' | 'plantilla_recurrente' | 'evento_sgo' | 'accion_sgo' | 'indicador_sgo' | 'medicion_indicador_sgo' | 'control_programado_sgo' | 'ejecucion_control_sgo' | 'agenda_iso' | 'tarea_sgo' | 'comentario_tarea_sgo' | 'colaborador_epp' | 'entrega_epp' | 'solicitud_epp' | 'regla_epp' | 'personal_logistica' | 'control_calidad' | 'lotes_consumo'
  entidadId: string
  tipo: 'upsert' | 'delete'
  payload: unknown
  ts: string
  sincronizado: boolean
  intentos?: number      // v1.18: reintentos acumulados (para no loopear infinito)
  errorSync?: string     // v1.18: si esta seteado, la op quedo "descartada" por error definitivo
}

export const SECTORES: Sector[] = [
  { id: 'corte_conformado', nombre: 'Corte y conformado', linea: 'general', supervisor: 'Santiago Yori', operarios: 3 },
  { id: 'soldadura_dist', nombre: 'Soldadura Cuba y Tapa Distribucion', linea: 'distribucion', supervisor: 'Santiago Yori', operarios: 4 },
  { id: 'soldadura_rural', nombre: 'Soldadura Cuba y Tapa Rural', linea: 'rural', supervisor: 'Santiago Yori', operarios: 2 },
  { id: 'lavado_pintura', nombre: 'Lavado y Pintura', linea: 'general', supervisor: 'Santiago Yori', operarios: 2 },
  { id: 'bob_dist_at', nombre: 'Bobinado Distribucion A.T.', linea: 'distribucion', supervisor: 'Ulises Kaiser', operarios: 7 },
  { id: 'bob_dist_bt', nombre: 'Bobinado Distribucion B.T.', linea: 'distribucion', supervisor: 'Ulises Kaiser', operarios: 3 },
  { id: 'bob_rural_at', nombre: 'Bobinado Rural A.T.', linea: 'rural', supervisor: 'Ulises Kaiser', operarios: 5 },
  { id: 'bob_rural_bt', nombre: 'Bobinado Rural B.T.', linea: 'rural', supervisor: 'Ulises Kaiser', operarios: 1 },
  { id: 'montaje_pa_dist', nombre: 'Montaje PA Distribucion', linea: 'distribucion', supervisor: 'Omar Bender', operarios: 5 },
  { id: 'montaje_po_dist', nombre: 'Montaje PO Distribucion', linea: 'distribucion', supervisor: 'Omar Bender', operarios: 6 },
  { id: 'montaje_pa_rural', nombre: 'Montaje PA Rural', linea: 'rural', supervisor: 'Omar Bender', operarios: 5 },
  { id: 'montaje_po_rural', nombre: 'Montaje PO Rural', linea: 'rural', supervisor: 'Omar Bender', operarios: 3 },
  { id: 'laboratorio', nombre: 'Laboratorio', linea: 'general', supervisor: 'Rocio', operarios: 2 },
]

// ============================================================
// CAUSAS DE PARADA — catalogo de planta (relevamiento gerencia 2026-06).
// 'codigo' = numero de causa en la planilla maestra de planta (para SAP/reportes).
// Para sumar causas: agregar una linea aqui. El UI (ModalParada) las agrupa por
// categoria y trae buscador; no hay que tocar componentes.
// ============================================================
// Area de demoras: agrupa los sectores que comparten el MISMO listado de causas.
// El operario solo ve las causas de su area (+ las globales). v1.7.
export type AreaDemora = 'bobinado' | 'herreria' | 'montaje' | 'pintura' | 'general'

export const AREA_DEMORA_POR_SECTOR: Record<SectorId, AreaDemora> = {
  bob_dist_at: 'bobinado', bob_dist_bt: 'bobinado', bob_rural_at: 'bobinado', bob_rural_bt: 'bobinado',
  corte_conformado: 'herreria', soldadura_dist: 'herreria', soldadura_rural: 'herreria',
  montaje_pa_dist: 'montaje', montaje_po_dist: 'montaje', montaje_pa_rural: 'montaje', montaje_po_rural: 'montaje',
  lavado_pintura: 'pintura',
  laboratorio: 'general',
}
export function areaDemora(id: SectorId): AreaDemora {
  return AREA_DEMORA_POR_SECTOR[id] ?? 'general'
}

export interface CausaParadaDef {
  id: CausaParada
  label: string
  categoria: CategoriaParada
  codigo?: number          // numero en la planilla maestra de planta
  // Areas donde aplica la causa. Sin definir = GLOBAL (visible en todas las
  // secciones, ej. Almuerzo). El operario ve: su area + las globales.
  areas?: AreaDemora[]
  // v1.76: causa RETIRADA. Ya no se ofrece al operario en ninguna seccion, pero
  // sigue en el catalogo para que las paradas YA registradas con ella conserven
  // su etiqueta en Gantt, KPIs y Pareto (causaLabel cae al id crudo si no esta).
  // No borrar la entrada: se rompe el historico.
  retirada?: boolean
  // v1.94: es un RETRABAJO. El operario tiene que explicar en pocas palabras que
  // paso, porque esta parada abre sola una no conformidad en SGO y Lara la
  // investiga sin haber estado en planta. Se marca con un flag y NO buscando la
  // palabra "retrabajo" en el label: hay causas que son retrabajo sin llamarse
  // asi ("Solucionando retrabajo" si, "Bobina de BT defectuosa" no).
  esRetrabajo?: boolean
}

export const CAUSAS_PARADA: CausaParadaDef[] = [
  // ===== BOBINADO (catalogo original; sin cambios). 'general' = tambien Laboratorio.
  { id: 'espera_prod_bt', label: 'Espera produccion de BT', categoria: 'material', codigo: 1, areas: ['bobinado', 'general'] },
  // v2.02: se aclara el nombre ahora que es la unica de aislacion que queda.
  { id: 'espera_prod_aislacion', label: 'Espera de aislacion (produccion)', categoria: 'material', codigo: 2, areas: ['bobinado', 'general'] },
  { id: 'espera_alambre', label: 'Espera de alambre (cobre o aluminio)', categoria: 'material', codigo: 30, areas: ['bobinado', 'general'] },
  { id: 'espera_especificaciones', label: 'Espera especificaciones tecnicas / diseno', categoria: 'material', codigo: 28, areas: ['bobinado', 'general'] },
  { id: 'espera_canales', label: 'Espera de canales (logistica)', categoria: 'logistica', codigo: 31, areas: ['bobinado', 'general'] },
  { id: 'espera_consumibles', label: 'Espera de consumibles (logistica)', categoria: 'logistica', codigo: 32, areas: ['bobinado', 'general'] },
  { id: 'espera_gas_oxigeno', label: 'Espera gas y oxigeno (logistica)', categoria: 'logistica', codigo: 36, areas: ['bobinado', 'general'] },
  { id: 'pasillos_obstruidos', label: 'Pasillos obstruidos', categoria: 'logistica', codigo: 17, areas: ['bobinado', 'general'] },
  // v2.02 (revision de produccion + SGO): pasa de logistica a personal. No es un
  // problema de abastecimiento: las companeras esperan a un companero del area
  // que las ayude a subir o bajar la bobina del eje de la bobinadora.
  { id: 'subir_bajar_bobina', label: 'Espera para subir / bajar bobina', categoria: 'personal', codigo: 21, areas: ['bobinado', 'general'] },
  // v2.02: las cuatro de maquina se habilitan tambien en HERRERIA. Antes el
  // herrero no tenia que elegir si se cortaba la luz o se rompia una herramienta.
  { id: 'mant_correctivo', label: 'Mantenimiento correctivo', categoria: 'maquina', codigo: 5, areas: ['bobinado', 'general', 'herreria'] },
  { id: 'mant_preventivo', label: 'Mantenimiento preventivo', categoria: 'maquina', codigo: 6, areas: ['bobinado', 'general', 'herreria'] },
  { id: 'replanif_cambio', label: 'Replanificacion cambio potencia / modelo', categoria: 'maquina', codigo: 16, areas: ['bobinado', 'general', 'herreria'] },
  { id: 'falta_herramienta', label: 'Faltante / rotura de herramienta', categoria: 'maquina', codigo: 27, areas: ['bobinado', 'general'] },
  { id: 'espera_soldadora', label: 'Espera soldadora', categoria: 'maquina', codigo: 35, areas: ['bobinado', 'general'] },
  // v2.12: UNA sola causa de corte de luz para TODA la planta. Un corte es un
  // evento unico: si cada area usa la suya, el Pareto lo parte en tres barras
  // chicas y el problema se ve mas chico de lo que es (mismo error que tenian
  // los seis "Retrabajo" de herreria). Es tambien la causa que inyecta el
  // registro de cortes de planificacion (ver lib/cortesLuz.ts).
  { id: 'corte_luz', label: 'Corte de luz', categoria: 'maquina', codigo: 37, areas: ['bobinado', 'general', 'herreria', 'montaje', 'pintura'] },
  { id: 'capacitacion', label: 'Capacitacion laboral', categoria: 'personal', codigo: 8, areas: ['bobinado', 'general'] },
  { id: 'reunion_charla', label: 'Reunion / charla', categoria: 'personal', codigo: 9, areas: ['bobinado', 'general'] },
  { id: 'ayuda_sector', label: 'Ayuda en sector', categoria: 'personal', codigo: 19, areas: ['bobinado', 'general'] },
  { id: 'ayuda_otro_sector', label: 'Ayuda en otro sector', categoria: 'personal', codigo: 39, areas: ['bobinado', 'general'] },
  { id: 'retiro', label: 'Retiro', categoria: 'personal', codigo: 23, areas: ['bobinado', 'general'] },
  { id: 'accidente_laboral', label: 'Accidente laboral', categoria: 'personal', codigo: 29, areas: ['bobinado', 'general'] },
  { id: 'espera_encargado', label: 'Espera a encargado', categoria: 'personal', codigo: 4, areas: ['bobinado', 'general'] },
  // v2.02: sale de CALIDAD y pasa a MAQUINA. El operario no la usa para reportar
  // un defecto: la usa porque el taco fallado la obliga a suplementar para poder
  // bobinar bien, y eso le come tiempo. Como calidad abria una no conformidad
  // que nadie iba a investigar. Deja de abrir NC.
  { id: 'taco_defectuoso', label: 'Taco defectuoso', categoria: 'maquina', codigo: 38, areas: ['bobinado', 'general'] },
  { id: 'retrabajo', label: 'Retrabajo', categoria: 'calidad', codigo: 10, areas: ['bobinado', 'general'], esRetrabajo: true },
  { id: 'calidad_alambre', label: 'Problemas calidad del alambre o planchuela', categoria: 'calidad', codigo: 18, areas: ['bobinado', 'general'] },
  { id: 'bobina_bt_defectuosa', label: 'Bobina de BT defectuosa', categoria: 'calidad', codigo: 40, areas: ['bobinado', 'general'] },
  { id: 'espera_peso_kg', label: 'Espera peso kg', categoria: 'material', codigo: 40, areas: ['bobinado', 'general'] },

  // ===== HERRERIA (Corte y conformado + Soldaduras) =====
  { id: 'her_espera_cuba', label: 'Espera cuba', categoria: 'material', areas: ['herreria'] },
  { id: 'her_espera_materiales', label: 'Espera materiales / herramientas / etc.', categoria: 'material', areas: ['herreria'] },
  { id: 'her_falta_tapa', label: 'Falta de tapa', categoria: 'material', areas: ['herreria'] },
  // v2.02: de 6 retrabajos de herreria quedan 3. Los otros 3 decian lo mismo con
  // otras palabras y partian el Pareto en barras chicas: el problema se veia mas
  // chico de lo que es. Se RETIRAN, no se borran (el historico las referencia).
  { id: 'her_retrabajo_tercero', label: 'Retrabajo de un 3° del sector', categoria: 'calidad', areas: ['herreria'] , esRetrabajo: true, retirada: true },
  { id: 'her_retrabajo_propio', label: 'Retrabajo propio', categoria: 'calidad', areas: ['herreria'] , esRetrabajo: true, retirada: true },
  { id: 'her_retrabajo_cuba_tapa_tanque', label: 'Retrabajo en su cuba / tapa / tanque', categoria: 'calidad', areas: ['herreria'] , esRetrabajo: true, retirada: true },
  { id: 'her_retrabajo', label: 'Retrabajo', categoria: 'calidad', areas: ['herreria'] , esRetrabajo: true },
  { id: 'her_retrabajo_otro_sector', label: 'Retrabajo (de otro sector)', categoria: 'calidad', areas: ['herreria'] , esRetrabajo: true },
  { id: 'her_retrabajo_proveedor', label: 'Retrabajo (problemas proveedor)', categoria: 'calidad', areas: ['herreria'] , esRetrabajo: true },
  { id: 'her_perdidas_hermetizado', label: 'Perdidas en hermetizado', categoria: 'calidad', areas: ['herreria'] },
  // v2.02: retirada. El hermetizado es parte del proceso, no una parada.
  { id: 'her_hermetizado', label: 'Hermetizado', categoria: 'otra', areas: ['herreria'], retirada: true },
  { id: 'her_capacitacion', label: 'Capacitacion', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_reunion_charla', label: 'Reunion informativa / charla', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_ayuda_sector', label: 'Ayuda en sector u otro sector', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_finaliza_companero', label: 'Finaliza trabajo de companero', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_trabajos_no_planificados', label: 'Realizacion de trabajos no planificados', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_orden_limpieza', label: 'Orden y limpieza', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_retiro', label: 'Retiro', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_accidente_laboral', label: 'Accidente laboral', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_suspension', label: 'Suspension', categoria: 'personal', areas: ['herreria'] },
  { id: 'her_licencia_ausencia', label: 'Licencia / ausencia no programada', categoria: 'personal', areas: ['herreria'] },

  // ===== MONTAJE (PA/PO Distribucion y Rural) =====
  { id: 'mon_espera_prensayugos', label: 'Espera / faltan prensayugos', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_nucleo', label: 'Espera / falta nucleo', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_bobina', label: 'Espera bobina', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_chapones', label: 'Espera / faltan chapones', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_tacos', label: 'Espera / faltan tacos', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_cartones', label: 'Espera cartones', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_patas', label: 'Espera patas', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_chapa', label: 'Espera chapa', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_aislador', label: 'Espera / falta aislador', categoria: 'material', areas: ['montaje'] },
  { id: 'mon_espera_tubo_oxigeno', label: 'Espera tubo oxigeno', categoria: 'logistica', areas: ['montaje'] },
  { id: 'mon_error_entrega_insumos', label: 'Error en entrega de insumos', categoria: 'logistica', areas: ['montaje'] },
  { id: 'mon_obstruccion_sector', label: 'Sin lugar / obstruccion en el sector', categoria: 'logistica', areas: ['montaje'] },
  { id: 'mon_espera_relaciometro', label: 'Espera relaciometro', categoria: 'maquina', areas: ['montaje'] },
  { id: 'mon_espera_secado_pintura', label: 'Espera secado pintura o barnizado', categoria: 'maquina', areas: ['montaje'] },
  // v2.12: retirada. La reemplaza 'corte_luz', unica para toda la planta.
  { id: 'mon_sin_luz', label: 'Sin luz', categoria: 'maquina', areas: ['montaje'], retirada: true },
  { id: 'mon_espera_soldador', label: 'Espera / falta soldador', categoria: 'personal', areas: ['montaje'] },
  { id: 'mon_capacitacion', label: 'Capacitacion', categoria: 'personal', areas: ['montaje'] },
  { id: 'mon_reunion_charla', label: 'Reunion informativa / charla', categoria: 'personal', areas: ['montaje'] },
  { id: 'mon_ayuda_sector', label: 'Ayuda en el sector', categoria: 'personal', areas: ['montaje'] },
  { id: 'mon_ayuda_otro_sector', label: 'Ayuda en otro sector', categoria: 'personal', areas: ['montaje'] },
  { id: 'mon_retiro', label: 'Retiro', categoria: 'personal', areas: ['montaje'] },
  { id: 'mon_retrabajo_bobina', label: 'Retrabajo bobina', categoria: 'calidad', areas: ['montaje'] , esRetrabajo: true },
  { id: 'mon_no_da_relacion', label: 'No da relacion la/s bobina/s', categoria: 'calidad', areas: ['montaje'] },
  // v1.99: se REEMPLAZA por tres causas especificas. La generica juntaba chapa,
  // prensayugos, llave y angulos en una sola linea, asi que el Pareto decia
  // "insumos defectuosos" sin poder accionar sobre nada. Se RETIRA (no se borra):
  // hay paradas historicas con este id y causaLabel caeria al id crudo.
  { id: 'mon_insumos_defectuosos', label: 'Materiales o insumos defectuosos (chapa, prensayugos, llave, angulos)', categoria: 'calidad', areas: ['montaje'], retirada: true },
  { id: 'mon_chapa_nucleo_defectuosa', label: 'Chapa nucleo defectuoso', categoria: 'calidad', areas: ['montaje'] },
  { id: 'mon_prensayugo_defectuoso', label: 'Prensayugo defectuoso', categoria: 'calidad', areas: ['montaje'] },
  { id: 'mon_conmutador_defectuoso', label: 'Conmutador defectuoso', categoria: 'calidad', areas: ['montaje'] },
  { id: 'mon_modif_materiales', label: 'Modificacion de materiales / insumos recibidos', categoria: 'calidad', areas: ['montaje'] },
  { id: 'mon_solucionando_retrabajo', label: 'Solucionando retrabajo', categoria: 'calidad', areas: ['montaje'] , esRetrabajo: true },
  { id: 'mon_pintaron_prensayugo', label: 'Pintaron prensayugo en el sector', categoria: 'otra', areas: ['montaje'] },
  { id: 'mon_espera_conmutador', label: 'Espera / falta conmutador', categoria: 'logistica', areas: ['montaje'] },
  { id: 'mon_espera_varillas_roscadas', label: 'Espera / falta varillas roscadas', categoria: 'logistica', areas: ['montaje'] },

  // ===== PINTURA (Lavado y Pintura) =====
  { id: 'pin_falta_cubas', label: 'Falta de cubas', categoria: 'material', areas: ['pintura'] },
  { id: 'pin_falta_material_logistico', label: 'Falta de material logistico', categoria: 'logistica', areas: ['pintura'] },
  // v2.12: retirada. La reemplaza 'corte_luz', unica para toda la planta.
  { id: 'pin_corte_luz', label: 'Corte de luz', categoria: 'maquina', areas: ['pintura'], retirada: true },
  // v1.94: Pintura no tenia causa de retrabajo y es una de las areas que la
  // necesita. `integraciones.ts` ya la mapeaba a PIN_ACABADO sin que existiera.
  { id: 'pin_retrabajo', label: 'Retrabajo de pintura', categoria: 'calidad', areas: ['pintura'], esRetrabajo: true },

  // ===== v1.11: nuevas esperas de ABASTECIMIENTO (disparan alerta a Logistica) =====
  { id: 'mon_espera_consumibles', label: 'Espera de consumibles', categoria: 'logistica', areas: ['montaje'] },
  // v1.88 — TRES DEMORAS NUEVAS DE MONTAJE (pedido de Lorenzo).
  // `areas: ['montaje']` alcanza a las CUATRO estaciones —PA y PO, distribucion
  // y rural— porque areaDemora las mapea todas a 'montaje'. No hay que duplicar.
  { id: 'mon_espera_aceite', label: 'Falta / espera de aceite', categoria: 'logistica', areas: ['montaje'] },
  // v2.02: retiradas por decision de produccion. El ensayo extra se empezo a
  // pedir "por las dudas" por la cantidad de anillados, y no es una demora del
  // proceso normal de montaje. OJO: con esto la PWA deja de medir el tiempo que
  // montaje pasa esperando al laboratorio.
  { id: 'mon_espera_ensayo_lab', label: 'Espera ensayo de laboratorio', categoria: 'laboratorio', areas: ['montaje'], retirada: true },
  { id: 'mon_espera_prueba_tension', label: 'Espera prueba de tension', categoria: 'laboratorio', areas: ['montaje'], retirada: true },
  { id: 'her_espera_consumibles', label: 'Espera de consumibles', categoria: 'logistica', areas: ['herreria'] },
  { id: 'her_espera_materia_prima', label: 'Espera de materia prima', categoria: 'material', areas: ['herreria'] },
  { id: 'her_espera_gas', label: 'Espera de gas', categoria: 'logistica', areas: ['herreria'] },
  { id: 'bob_espera_planchuela', label: 'Espera de planchuela (cobre o aluminio)', categoria: 'material', areas: ['bobinado'] },
  { id: 'bob_espera_folio', label: 'Espera de folio (cobre o aluminio)', categoria: 'material', areas: ['bobinado'] },
  // v2.02: retirada por duplicada. Convivia con 'espera_prod_aislacion' y nadie
  // sabia cual elegir; la aislacion que falta se pide con la de produccion.
  { id: 'bob_espera_aislacion', label: 'Espera de aislacion (canales, pressphan, diamantado)', categoria: 'material', areas: ['bobinado'], retirada: true },

  // ===== GLOBALES (visibles en TODAS las secciones) =====
  // No productiva (NO penaliza el OEE: pausa programada de planta).
  { id: 'almuerzo', label: 'Almuerzo', categoria: 'no_productiva', codigo: 50 },
  // v1.76: RETIRADA de todas las secciones productivas (antes solo de Montaje).
  // Se mantiene la definicion SOLO para leer el historico. No se ofrece mas.
  { id: 'otra', label: 'Otra', categoria: 'otra', retirada: true },
  // v1.17: parada AUTOMATICA (no la elige el operario; areas:[] la oculta del modal).
  // Cubre el lapso entre que una tarea se finaliza y se REABRE: tiempo NO productivo
  // que no debe contar (error de carga o retrabajo).
  // v2.36: el nombre era "Reapertura / retrabajo (no productivo)". En el Gantt la
  // tarea parecía haberse convertido en retrabajo, cuando el caso más común es una
  // tarea de FABRICACIÓN que se cierra un tiempo por falta de material. La
  // reapertura nunca tocó el tipo de la tarea: sólo cambia el nombre. El `id`
  // queda igual (lo referencian las paradas guardadas y la FK de Supabase).
  { id: 'reapertura', label: 'Tarea cerrada temporalmente', categoria: 'no_productiva', areas: [] },
]

// v1.11: causas de ABASTECIMIENTO que disparan la alerta de Logistica cuando una
// tarea queda 'pausada' por una de ellas. (Esperas de material / insumo / gas.)
export const CAUSAS_LOGISTICA = new Set<CausaParada>([
  // Bobinado
  'espera_alambre', 'espera_consumibles', 'espera_gas_oxigeno', 'espera_canales',
  'bob_espera_planchuela', 'bob_espera_folio', 'bob_espera_aislacion',
  // Montaje
  'mon_espera_prensayugos', 'mon_espera_nucleo', 'mon_espera_bobina', 'mon_espera_chapones',
  'mon_espera_tacos', 'mon_espera_cartones', 'mon_espera_patas', 'mon_espera_chapa',
  'mon_espera_aislador', 'mon_espera_tubo_oxigeno', 'mon_error_entrega_insumos',
  // v1.88: el aceite SI lo provee el pañol -> genera pedido de material.
  // Las dos esperas de laboratorio NO entran aca a proposito: el operario no
  // espera un insumo, y a Giuliano le llegaria un pedido que no puede resolver.
  'mon_espera_aceite',
  'mon_insumos_defectuosos', 'mon_modif_materiales', 'mon_espera_consumibles',
  // v1.99: las tres que reemplazan a 'mon_insumos_defectuosos'. Siguen pidiendo
  // material al pañol: si la pieza vino fallada, hace falta el repuesto.
  'mon_chapa_nucleo_defectuosa', 'mon_prensayugo_defectuoso', 'mon_conmutador_defectuoso',
  // Herreria
  'her_espera_cuba', 'her_espera_materiales', 'her_falta_tapa',
  'her_espera_consumibles', 'her_espera_materia_prima', 'her_espera_gas',
])
export function esCausaLogistica(c: CausaParada): boolean {
  return CAUSAS_LOGISTICA.has(c)
}

// Causas visibles para un sector: las de su area + las globales (sin areas).
// v1.17: en MONTAJE no se ofrecia la causa generica "Otra" (decision de planta).
// v1.76: esa decision se extiende a TODAS las secciones productivas via el flag
// `retirada`. El operario tiene que elegir un motivo concreto: una parada
// cargada como "Otra" no sirve para el Pareto ni para accionar sobre la causa.
export function causasDeSector(id: SectorId): CausaParadaDef[] {
  const area = areaDemora(id)
  return CAUSAS_PARADA.filter((c) => {
    if (c.retirada) return false
    if (c.areas && !c.areas.includes(area)) return false
    return true
  })
}

export const CATEGORIA_LABEL: Record<CategoriaParada, string> = {
  material: 'Materiales / produccion', logistica: 'Logistica', maquina: 'Maquina / equipo',
  personal: 'Personal', calidad: 'Calidad', laboratorio: 'Laboratorio',
  no_productiva: 'Pausas programadas', otra: 'Otras',
}

export function sectorById(id: SectorId): Sector {
  return SECTORES.find((s) => s.id === id)!
}
export function causaLabel(c: CausaParada): string {
  return CAUSAS_PARADA.find((x) => x.id === c)?.label ?? c
}
// Paradas no productivas (almuerzo, pausas programadas): no penalizan el OEE.
// ============================================================
// v1.94 — RETRABAJOS: el operario explica en pocas palabras qué pasó.
//
// Una parada de retrabajo abre SOLA una no conformidad en SGO
// (TareaCard.confirmarParada -> noConformidadDesdeParada) y Lara la investiga
// sin haber estado en planta. Sin una línea del operario, esa investigación
// arranca a ciegas.
//
// El tope existe a propósito: se carga en una tablet, con guantes y la máquina
// parada. No es un informe, es una pista.
//
// v2.02 — sube de 10 a 25 palabras. En la revisión de producción y SGO, casi
// todos los comentarios pedían saber "cuál fue el defecto" y "cuál es la raíz
// del problema". Eso no entra en 10 palabras: el operario terminaba escribiendo
// un telegrama que no le servía a Lara para investigar.
// OJO: el nombre dice RETRABAJO pero desde v2.02 el tope rige para TODA causa
// que pida explicación (ver requiereExplicacion), no solo los retrabajos.
// ============================================================
export const MAX_PALABRAS_RETRABAJO = 25

export function esCausaRetrabajo(c: CausaParada): boolean {
  return CAUSAS_PARADA.find((x) => x.id === c)?.esRetrabajo === true
}

/**
 * v2.02 — ¿esta causa obliga al operario a contar qué pasó?
 *
 * Hasta v2.01 la explicación se pedía SOLO en las causas con el flag
 * `esRetrabajo`. En la revisión de producción y SGO, Lorenzo pidió lo mismo para
 * el resto de las causas de calidad: "chapa núcleo defectuoso", "prensayugo
 * defectuoso", "no da relación la/s bobina/s" abren una no conformidad igual, y
 * sin una línea del operario esa NC nace vacía.
 *
 * IMPORTANTE: es una función APARTE de `esCausaRetrabajo` a propósito. Esa otra
 * decide qué investiga Lara en el circuito de retrabajos de SGO; si le hubiera
 * agregado las causas de calidad, le habría duplicado la cola de investigación
 * sin que nadie lo pidiera. Acá solo se decide si el modal pide texto.
 */
export function requiereExplicacion(c: CausaParada): boolean {
  const def = CAUSAS_PARADA.find((x) => x.id === c)
  if (!def) return false
  return def.esRetrabajo === true || def.categoria === 'calidad'
}

/** Palabras reales de un texto (ignora espacios de más y saltos de línea). */
export function contarPalabras(texto: string): number {
  return texto.trim().split(/\s+/).filter(Boolean).length
}

export function esParadaNoProductiva(c: CausaParada): boolean {
  return CAUSAS_PARADA.find((x) => x.id === c)?.categoria === 'no_productiva'
}
// v1.8: una reparacion es tiempo NO productivo (se excluye del OEE, no penaliza).
export function esReparacion(t: { tipo?: TipoTarea }): boolean {
  return t.tipo === 'reparacion'
}

// ============================================================
// MATRIZ "HERRERIA" (v1.3)
// Estos 4 sectores de planificacion son sub-etapas operativas servidas por el
// pool unico de Herreria (sector matriz). Al asignar tareas en cualquiera de
// estos sectores, la lista de colaboradores debe mostrar EXCLUSIVAMENTE a los
// operarios cuya nomina pertenece a "Herreria" (grupoNomina = 'herreria').
// ============================================================
export const SECTORES_HERRERIA: SectorId[] = [
  'corte_conformado', 'soldadura_dist', 'soldadura_rural', 'lavado_pintura',
]
export function esSectorHerreria(id: SectorId): boolean {
  return SECTORES_HERRERIA.includes(id)
}

// Colaboradores elegibles para asignar una tarea en un sector dado.
// - Sub-etapa de Herreria  -> SOLO operarios del pool 'herreria'.
// - Cualquier otro sector  -> operarios cuyo array `sectores` incluye ese sector.
export function operariosParaSector(sectorId: SectorId, todos: Usuario[]): Usuario[] {
  const ops = todos.filter((u) => u.rol === 'operario' && u.activo)
  if (esSectorHerreria(sectorId)) {
    return ops.filter((u) => u.grupoNomina === 'herreria')
  }
  return ops.filter((u) => u.sectores.includes(sectorId))
}

// ============================================================
// TABLET COMPARTIDA — MONTAJE RURAL (v1.74)
//
// En Montaje Rural varios operarios usan UNA sola tablet y no quieren estar
// cerrando sesión entre tarea y tarea. Por eso la tablet entra con una cuenta
// de EQUIPO ("Equipo Montaje PA/PO Rural") y el responsable real de cada tarea
// se elige en un desplegable dentro de la tarjeta.
//
// El problema que esto resuelve: al iniciar una tarea, la app estampaba como
// operario al usuario logueado. Con la cuenta de equipo, TODAS las tareas
// quedaban a nombre del "Equipo", y el Gantt las apilaba en una sola fila en
// vez de mostrarlas por persona.
// ============================================================
const MONTAJE_RURAL: SectorId[] = ['montaje_pa_rural', 'montaje_po_rural']

/** ¿El sector usa la tablet compartida con selector de operario? */
export function esMontajeRural(id: SectorId): boolean {
  return MONTAJE_RURAL.includes(id)
}

/**
 * Cuentas de EQUIPO (no son personas). Nunca deben quedar como responsable real
 * de una tarea: sirven solo para que la tablet tenga sesión abierta.
 * Si se agregan más líneas compartidas, sumarlas acá.
 */
export const CUENTAS_EQUIPO: string[] = ['montaje_linea2_par', 'montaje_linea2_por']

export function esCuentaEquipo(u?: { usuario?: string } | null): boolean {
  return !!u?.usuario && CUENTAS_EQUIPO.includes(u.usuario)
}

/**
 * Colaboradores REALES que se pueden elegir en el desplegable de una tarea:
 * los del sector, sin las cuentas de equipo.
 */
export function colaboradoresReales(sectorId: SectorId, todos: Usuario[]): Usuario[] {
  return operariosParaSector(sectorId, todos).filter((u) => !esCuentaEquipo(u))
}

// --- Helpers de sectores de bobinado ---
const BOB_AT: SectorId[] = ['bob_dist_at', 'bob_rural_at']
const BOB_BT: SectorId[] = ['bob_dist_bt', 'bob_rural_bt']
export function esBobinadoAT(id: SectorId): boolean { return BOB_AT.includes(id) }
export function esBobinadoBT(id: SectorId): boolean { return BOB_BT.includes(id) }
export function esBobinado(id: SectorId): boolean { return esBobinadoAT(id) || esBobinadoBT(id) }

/**
 * v1.76 — CATALOGO DE BOBINAS COMPARTIDO ENTRE DISTRIBUCION Y RURAL.
 *
 * Cada semielaborado del catalogo maestro viene etiquetado con el sector que lo
 * fabrica "de fabrica" (BOBALT... -> bob_dist_at, etc.). Eso impedia que el
 * planificador le cargara una bobina de distribucion a un bobinador rural: el
 * desplegable salia vacio.
 *
 * Regla: un componente sirve a un sector si es el suyo, o si AMBOS son de
 * bobinado del MISMO NIVEL (AT con AT, BT con BT). Es simetrico: distribucion
 * tambien puede tomar bobinas rurales. Va en linea con el pool unico de 30
 * bobinadoras (ver maquinaSirveSector).
 *
 * El nivel NO se cruza a proposito: requiereDatosBobinado le pide al operario
 * diametro interno + externo en BT y solo externo en AT. Mezclar AT con BT le
 * cambiaria los campos del formulario al bobinador.
 *
 * NO aplica a montaje, herreria ni pintura: ahi el sector sigue siendo exacto.
 */
// v1.76 fix: `ComponenteSemielaborado.sectorId` es `SectorId | null` (un
// componente del catálogo puede no tener sector productivo asignado). Se acepta
// null y se responde false: sin sector, no lo fabrica nadie.
export function componenteSirveSector(componenteSectorId: SectorId | null, sectorId: SectorId): boolean {
  // Hay componentes del catalogo maestro SIN sector asignado (sectorId null).
  // Igual que antes, no se ofrecen en ningun sector: no se sabe quien los fabrica.
  if (!componenteSectorId) return false
  if (componenteSectorId === sectorId) return true
  if (esBobinadoAT(componenteSectorId) && esBobinadoAT(sectorId)) return true
  if (esBobinadoBT(componenteSectorId) && esBobinadoBT(sectorId)) return true
  return false
}

/**
 * true si el componente lo fabrica normalmente OTRO sector (se comparte por la
 * regla de arriba). Sirve para avisarlo en la UI y que el planificador no cargue
 * una bobina de la otra linea sin darse cuenta.
 */
export function componenteEsDeOtroSector(componenteSectorId: SectorId | null, sectorId: SectorId): boolean {
  return !!componenteSectorId && componenteSectorId !== sectorId && componenteSirveSector(componenteSectorId, sectorId)
}

// Que campos tecnicos de bobinado requiere un sector (null = ninguno).
export interface ReqBobinado { interno: boolean; externo: boolean; codigo: boolean }
export function requiereDatosBobinado(id: SectorId): ReqBobinado | null {
  if (esBobinadoBT(id)) return { interno: true, externo: true, codigo: true }
  if (esBobinadoAT(id)) return { interno: false, externo: true, codigo: true }
  return null
}

// ============================================================
// EPP (v1.83) — registro de entrega de elementos de protección personal.
// Reemplaza la planilla R.I.T 7.1.2 06. Ver src/epp/catalogo.ts.
// ============================================================

/** Una persona que recibe EPP. Puede venir de la nómina o cargarse a mano. */
export interface ColaboradorEpp {
  id: string
  nombre: string
  puestoId: string            // id de PUESTOS_EPP (soldadura, laser, pintura…)
  dni?: string                // DNI o legajo (la planilla lo pide)
  usuarioId?: string          // si salió de la nómina, el id del usuario
  activo: boolean             // de baja = no aparece para entregar, pero su historial queda
  creada: string
  creadaPor?: string
}

/** Una unidad entregada. Un registro = un casillero tildado en la planilla. */
export interface EntregaEpp {
  id: string
  colaboradorId: string
  eppKey: string              // key dentro del catálogo del puesto
  anio: number                // la ficha es anual y se reinicia el 1 de enero
  fecha: string               // ISO
  entregadaPor?: string       // usuario de pañol que la registró
  solicitudId?: string        // si salió por reposición extraordinaria aprobada
  observacion?: string
  // v2.45 — CORRECCIÓN. Una entrega mal registrada (ej. doble toque en "Entregar")
  // no se borra: se ANULA, con quién, cuándo y por qué. Una anulada no cuenta
  // para el cupo ni se dibuja como casillero, pero queda en el historial. Si se
  // borrara, cualquiera podría liberar cupo sin dejar rastro.
  anulada?: boolean
  anuladaEn?: string
  anuladaPor?: string
  motivoAnulacion?: string
}

/**
 * v2.45 — AJUSTE DE HyS sobre el catálogo de EPP.
 *
 * El catálogo base vive en código (src/epp/catalogo.ts, sale de la planilla).
 * HyS lo ajusta sin tocar código con estas reglas, en dos niveles:
 *   · ambito 'puesto'      → afecta a todos los de ese puesto.
 *   · ambito 'colaborador' → excepción para una persona puntual.
 * Se aplican en ese orden: catálogo → puesto → persona.
 *
 * Una regla por (ámbito, destino, EPP): el id es determinístico
 * `${ambito}:${ambitoId}:${eppKey}`, así editar dos veces no duplica.
 */
export interface ReglaEpp {
  id: string
  ambito: 'puesto' | 'colaborador'
  ambitoId: string            // puestoId o colaboradorId
  eppKey: string
  nombre?: string             // obligatorio si el EPP es nuevo (no está en el catálogo)
  frecuencia?: string
  limite?: number             // tope anual. undefined = hereda (salvo sinTope)
  sinTope?: boolean           // true = sin tope anual ("según uso")
  quitado?: boolean           // true = este EPP NO le corresponde
  actualizadoEn: string
  actualizadoPor?: string
}

/** Pedido de reposición fuera de cupo. Lo autoriza HyS (rol 'sgo'). */
export interface SolicitudEpp {
  id: string
  colaboradorId: string
  eppKey: string
  anio: number
  motivo: string              // por qué necesita más de lo que le corresponde
  estado: 'pendiente' | 'aprobada' | 'rechazada' | 'usada'
  pedidaEn: string
  pedidaPor?: string
  resueltaEn?: string
  resueltaPor?: string        // quién de HyS firmó
  comentarioHys?: string
}
