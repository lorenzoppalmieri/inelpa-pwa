// ============================================================
// v2.80 — CONTROLES DE CALIDAD: LAS PLANILLAS EN PAPEL, EN DIGITAL.
//
// ARCHIVO GENERADO desde las planillas vigentes (los textos se copiaron tal
// cual, corrigiendo solo dos errores de tipeo):
//   - R.I.T. 8.5.1/28 Control de calidad Herrería-Lavado-Pintura Distribución v04
//   - R.I.T. 8.5.1/23 Registro Control Calidad Montaje Distribución v08
//   - R.I.T. 8.5.1/27 Registro Control de calidad Montaje Rural v05
//
// Si cambia una planilla, se cambia ACÁ (con su versión): los controles ya
// hechos guardan el código RIT y la versión con la que se completaron.
//
// Cada punto se responde OK / No / N/A (v2.85: "No aplica" vale para todos los
// puntos de todas las planillas, porque depende del modelo de trafo).
// ============================================================

export type FormularioId =
  | 'herr_tapa_tanque' | 'herr_cuba' | 'lavado_pintura'
  | 'pa_dist' | 'enc_dist' | 'final_dist'
  | 'pa_rural' | 'enc_rural' | 'final_rural'

/** Un punto medible: el OK/No sale del valor contra la tolerancia, no se elige. */
export interface MedicionItem {
  /** Clave del valor dentro de `datos` del control. */
  campo: string
  unidad: string
  nominal: number
  tolMenos: number
  tolMas: number
}

export interface ItemCalidad {
  /** Numeración de la planilla ("4.1.2 a"). Es la clave del punto. */
  cod: string
  texto: string
  /** Agrupador de la planilla ("Baja tensión", "Llenado Integral"...). */
  grupo?: string
  medicion?: MedicionItem
}

export interface SeccionCalidad {
  titulo: string
  items: ItemCalidad[]
}

export interface CampoCalidad {
  key: string
  etiqueta: string
  tipo: 'texto' | 'hora'
  obligatorio?: boolean
  placeholder?: string
  /** v2.86: se dibuja debajo de otro campo (la relación, debajo de su bobina). */
  debajoDe?: string
  /** Abre el teclado numérico en la tablet. */
  decimal?: boolean
}

export interface FormularioCalidad {
  id: FormularioId
  titulo: string
  rit: string
  version: string
  secciones: SeccionCalidad[]
  campos: CampoCalidad[]
  /** La planilla lleva firma del encargado: queda "por validar" hasta que firma. */
  requiereValidacion: boolean
  validaQuien?: string
  /** Control final del trafo (dos columnas: Montaje y Producto Terminado). */
  esFinal?: boolean
}

const RIT_HERRERIA = { rit: 'R.I.T. 8.5.1/28', version: '04' }
const RIT_MONT_DIST = { rit: 'R.I.T. 8.5.1/23', version: '08' }
const RIT_MONT_RURAL = { rit: 'R.I.T. 8.5.1/27', version: '05' }

const CAMPO_ORIGEN: CampoCalidad = { key: 'origen', etiqueta: 'Origen', tipo: 'texto', placeholder: 'opcional' }
const CAMPOS_PA: CampoCalidad[] = [
  { key: 'bobina_f1', etiqueta: 'Bobina AT F1 (lote)', tipo: 'texto', obligatorio: true },
  { key: 'bobina_f2', etiqueta: 'Bobina AT F2 (lote)', tipo: 'texto', placeholder: 'si corresponde' },
  { key: 'bobina_f3', etiqueta: 'Bobina AT F3 (lote)', tipo: 'texto', placeholder: 'si corresponde' },
  // v3.05: AT, BT y núcleo se completan solos con lo que entregó Logística (bobinasPA.ts).
  { key: 'bobina_bt_f1', etiqueta: 'Bobina BT F1 (lote)', tipo: 'texto', debajoDe: 'bobina_f1', placeholder: 'si corresponde' },
  { key: 'bobina_bt_f2', etiqueta: 'Bobina BT F2 (lote)', tipo: 'texto', debajoDe: 'bobina_f2', placeholder: 'si corresponde' },
  { key: 'bobina_bt_f3', etiqueta: 'Bobina BT F3 (lote)', tipo: 'texto', debajoDe: 'bobina_f3', placeholder: 'si corresponde' },
  // v2.86: valor de relación medido en PA, uno por bobina.
  { key: 'relacion_f1', etiqueta: 'Valor de relación F1', tipo: 'texto', decimal: true, debajoDe: 'bobina_f1' },
  { key: 'relacion_f2', etiqueta: 'Valor de relación F2', tipo: 'texto', decimal: true, debajoDe: 'bobina_f2', placeholder: 'si corresponde' },
  { key: 'relacion_f3', etiqueta: 'Valor de relación F3', tipo: 'texto', decimal: true, debajoDe: 'bobina_f3', placeholder: 'si corresponde' },
  { key: 'nucleo', etiqueta: 'Núcleo (lote)', tipo: 'texto', obligatorio: true },
]
const CAMPOS_ENC: CampoCalidad[] = [
  { key: 'salida_horno', etiqueta: 'Horario de salida del horno', tipo: 'hora' },
  { key: 'hora_encubado', etiqueta: 'Horario de encubado', tipo: 'hora' },
]

export const FORMULARIOS_CALIDAD: Record<FormularioId, FormularioCalidad> = {
  herr_tapa_tanque: {
    id: 'herr_tapa_tanque', titulo: 'Control de calidad · Tapa / Tanque', ...RIT_HERRERIA,
    campos: [CAMPO_ORIGEN], requiereValidacion: true, validaQuien: 'Encargado de Herrería',
    secciones: [{
      titulo: 'Tapa / Tanque',
      items: [
        { cod: '4.1.1', texto: 'Dimensiones tapa/tanque.' },
        { cod: '4.1.2 a', texto: 'Diámetro de las perforaciones.' },
        { cod: '4.1.2 b', texto: 'Ubicación de las perforaciones.' },
        { cod: '4.1.3', texto: 'Costuras en general (soldaduras).' },
        { cod: '4.1.4', texto: 'Costura Bulones AT.' },
        { cod: '4.1.5', texto: 'Ubicación Cáncamo.' },
        { cod: '4.1.6', texto: 'Ubicación Soporte L.' },
        { cod: '4.1.7', texto: 'Ubicación Conector de maza.' },
        { cod: '4.1.8 a', texto: 'Ubicación Niple - Válvula sobrepresión.', grupo: 'Llenado Integral' },
        { cod: '4.1.8 b', texto: 'Ubicación Caño de llenado.', grupo: 'Llenado Integral' },
        { cod: '4.1.9 a', texto: 'Ubicación y alineación Visores.', grupo: 'Con tanque' },
        { cod: '4.1.9 b', texto: 'Ubicación y alineación Caño de descarga.', grupo: 'Con tanque' },
        { cod: '4.1.9 c', texto: 'Ubicación y alineación Soporte.', grupo: 'Con tanque' },
        { cod: '4.1.9 d', texto: 'Cantidad Soporte.', grupo: 'Con tanque' },
        { cod: '4.1.10 a', texto: 'Ubicación Media arandela.' },
        { cod: '4.1.10 b', texto: 'Cantidad Media arandela.' },
        { cod: '4.1.11', texto: 'Ubicación Identificación de fases.' },
        { cod: '4.1.12', texto: 'Ubicación Soporte descargador.' },
        { cod: '4.1.13', texto: 'Número de transformador.' },
        { cod: '4.1.14', texto: 'Controlar restos de soldaduras.' },
        { cod: '4.1.15', texto: 'Hermeticidad.' },
      ],
    }],
  },
  herr_cuba: {
    id: 'herr_cuba', titulo: 'Control de calidad · Cuba', ...RIT_HERRERIA,
    campos: [CAMPO_ORIGEN], requiereValidacion: true, validaQuien: 'Encargado de Herrería',
    secciones: [{
      titulo: 'Cuba',
      items: [
        { cod: '4.2.1', texto: 'Medidas internas.' },
        { cod: '4.2.2 a', texto: 'Diámetro de las perforaciones.' },
        { cod: '4.2.2 b', texto: 'Ubicación de las perforaciones.' },
        { cod: '4.2.3 a', texto: 'Medidas de aletas en panel.' },
        { cod: '4.2.3 b', texto: 'Ubicación de aletas en panel.' },
        { cod: '4.2.3 c', texto: 'Cantidad de aletas en panel.' },
        { cod: '4.2.3 d', texto: 'Limpieza de las aletas.' },
        { cod: '4.2.4', texto: 'Costuras en general (soldaduras).' },
        { cod: '4.2.5 a', texto: 'Diámetro Alambres de tope.' },
        { cod: '4.2.5 b', texto: 'Separación entre los alambres.' },
        { cod: '4.2.5 c', texto: 'Posición alambre interno y externo.' },
        { cod: '4.2.6', texto: 'Ubicación Conector de maza.' },
        { cod: '4.2.7 a', texto: 'Ubicación Niples.' },
        { cod: '4.2.7 b', texto: 'Estado de la rosca (no golpeada).' },
        { cod: '4.2.7 c', texto: 'Perforación hacia la cuba.' },
        { cod: '4.2.8 a', texto: 'Medidas internas de la pata (alto y ancho).' },
        { cod: '4.2.8 b', texto: 'Medida largo de la pata.' },
        { cod: '4.2.8 c', texto: 'Diámetro de Perforación en los extremos.' },
        { cod: '4.2.8 d', texto: 'Ubicación de Perforación en los extremos.' },
        { cod: '4.2.8 e', texto: 'Trocha (separación entre los centros de la pata).' },
        { cod: '4.2.9 a', texto: 'Ubicación Media arandela.' },
        { cod: '4.2.9 b', texto: 'Cantidad Media arandela.' },
        { cod: '4.2.10 a', texto: 'Dimensiones del portaplaca.' },
        { cod: '4.2.10 b', texto: 'Ubicación del portaplaca.' },
        { cod: '4.2.11', texto: 'Controlar restos de soldadura.' },
        { cod: '4.2.12', texto: 'Hermeticidad.' },
      ],
    }],
  },
  lavado_pintura: {
    id: 'lavado_pintura', titulo: 'Control de calidad · Lavado y Pintura', ...RIT_HERRERIA,
    campos: [CAMPO_ORIGEN, { key: 'instrumento', etiqueta: 'Código del instrumento (espesores)', tipo: 'texto', obligatorio: true }],
    requiereValidacion: true, validaQuien: 'Encargado de Herrería',
    secciones: [
      {
        titulo: 'Lavado',
        items: [
        { cod: '4.3.1', texto: 'Superficie libre de aceite y grasa.' },
        { cod: '4.3.2', texto: 'Oxidación de la chapa.' },
        { cod: '4.3.3', texto: 'Secado de la pieza.' },
        { cod: '4.3.4', texto: 'Limpiar interiormente.' },
        { cod: '4.3.5', texto: 'Limpiar exteriormente.' },
        ],
      },
      {
        titulo: 'Pintura',
        items: [
        { cod: '4.4.1', texto: 'Preparación de la pintura.' },
        { cod: '4.4.2', texto: 'Condiciones para pintar.' },
        { cod: '4.4.3', texto: 'Espesor interno. Tolerancia: 40 micrones +10 -10', medicion: { campo: 'esp_int', unidad: 'µm', nominal: 40, tolMenos: 10, tolMas: 10 } },
        { cod: '4.4.4', texto: 'Espesor externo. Tolerancia: 110 micrones +10 -10', medicion: { campo: 'esp_ext', unidad: 'µm', nominal: 110, tolMenos: 10, tolMas: 10 } },
        { cod: '4.4.5', texto: 'Terminación final.' },
        ],
      },
    ],
  },
  pa_dist: {
    id: 'pa_dist', titulo: 'Control de calidad · Parte Activa (Distribución)', ...RIT_MONT_DIST,
    campos: CAMPOS_PA, requiereValidacion: false,
    secciones: [{
      titulo: 'Parte activa',
      items: [
        { cod: '4.1.1 a', texto: 'Núcleo cerrado y sin puntas dobladas' },
        { cod: '4.1.1 b', texto: 'Correcta ubicación de chapas de la columna' },
        { cod: '4.1.2 a', texto: 'Correcto ajuste de tuercas de varillas' },
        { cod: '4.1.2 b', texto: 'Presencia de arandelas de seguridad' },
        { cod: '4.1.3 a', texto: 'Tamaño, posición y cantidad de Tacos' },
        { cod: '4.1.3 b', texto: 'Dirección de canales de los Tacos' },
        { cod: '4.1.4 a', texto: 'Conmutador: Orden de las derivaciones' },
        { cod: '4.1.4 b', texto: 'Conmutador: Estado de los cables' },
        { cod: '4.1.4 c', texto: 'Conmutador: Calidad de la soldadura' },
        { cod: '4.1.5', texto: 'Distancia entre bobinas AT' },
        { cod: '4.1.6', texto: 'Distancia entre núcleo con BT' },
        { cod: '4.1.7', texto: 'Distancia entre aislación y prensayugo' },
        { cod: '4.1.8 a', texto: 'Soldadura de BT', grupo: 'Baja tensión' },
        { cod: '4.1.8 b', texto: 'Terminales: Correcto ajuste Tuerca/Contratuerca.', grupo: 'Baja tensión' },
        { cod: '4.1.8 c', texto: 'Juntas de pressphan: Cantidad correcta.', grupo: 'Baja tensión' },
        { cod: '4.1.8 d', texto: 'Aisladores: Correcto asiento sobre el terminal.', grupo: 'Baja tensión' },
        { cod: '4.1.8 e', texto: 'Aisladores: Correcta Ubicación.', grupo: 'Baja tensión' },
        { cod: '4.1.8 f', texto: 'Aisladores: No se encuentren dañados.', grupo: 'Baja tensión' },
        { cod: '4.1.8 g', texto: 'Distancia entre los terminales', grupo: 'Baja tensión' },
        { cod: '4.1.8 h', texto: 'Altura del terminal', grupo: 'Baja tensión' },
        { cod: '4.1.9 a', texto: 'Principio', grupo: 'Aislación' },
        { cod: '4.1.9 b', texto: 'Final', grupo: 'Aislación' },
        { cod: '4.1.9 c', texto: 'Derivaciones', grupo: 'Aislación' },
        { cod: '4.1.10 a', texto: 'Ancho y alto de las patas' },
        { cod: '4.1.10 b', texto: 'Posición de las patas' },
        { cod: '4.1.10 c', texto: 'Ubicación de la aislación entre el núcleo y pata' },
        { cod: '4.1.11 a', texto: 'Chapa maza: tamaño y espesor' },
        { cod: '4.1.11 b', texto: 'Chapa maza: ubicación en el núcleo' },
        { cod: '4.1.11 c', texto: 'Chapa maza: Aislación (en caso de que lleve)' },
        { cod: '4.1.12', texto: 'Control de relación final' },
      ],
    }],
  },
  enc_dist: {
    id: 'enc_dist', titulo: 'Control de calidad · Encubado (Distribución)', ...RIT_MONT_DIST,
    campos: CAMPOS_ENC, requiereValidacion: false,
    secciones: [{
      titulo: 'Encubado',
      items: [
        { cod: '4.2.1', texto: 'Control de megado final' },
        { cod: '4.2.2 a', texto: 'Correcto ajuste de Tuercas/contratuercas de las varillas' },
        { cod: '4.2.2 b', texto: 'Correcto ajuste de Tacos que afirman a las bobinas' },
        { cod: '4.2.2 c', texto: 'Correcto ajuste tuercas del terminal-planchuelas BT' },
        { cod: '4.2.3', texto: 'Posición del conmutador' },
        { cod: '4.2.4', texto: 'Distancia del conmutador al núcleo' },
        { cod: '4.2.5', texto: 'Distancia entre derivaciones y núcleo' },
        { cod: '4.2.6', texto: 'Distancia entre derivaciones y baja tensión' },
        { cod: '4.2.7', texto: 'Distancia Principio/Final/Derivación al prensayugo' },
        { cod: '4.2.8 a', texto: 'Interior de la cuba libre de suciedad' },
        { cod: '4.2.8 b', texto: 'Aletas de los paneles libres de agua' },
        { cod: '4.2.9', texto: 'Distancia AT a la cuba' },
      ],
    }],
  },
  final_dist: {
    id: 'final_dist', titulo: 'Control final (Distribución)', ...RIT_MONT_DIST,
    campos: [], requiereValidacion: false, esFinal: true,
    secciones: [{
      titulo: 'Control final',
      items: [
        { cod: '4.3.1', texto: 'Datos en placa identificatoria' },
        { cod: '4.3.2 a', texto: 'Libre de pérdidas en costuras' },
        { cod: '4.3.2 b', texto: 'Libre de pérdidas en sellado' },
        { cod: '4.3.2 c', texto: 'Libre de pérdidas en válvulas/tapas/tapones' },
        { cod: '4.3.3 a', texto: 'Ubicación identificación de fases' },
        { cod: '4.3.3 b', texto: 'Correcto estampado del n°de serie' },
        { cod: '4.3.4', texto: 'Terminaciones de Pintura' },
        { cod: '4.3.5 a', texto: 'Prolijidad de las costuras' },
        { cod: '4.3.5 b', texto: 'Alineación/posición de las partes soldadas y ensambladas' },
        { cod: '4.3.6 a', texto: 'Correcto ajuste de bulones' },
        { cod: '4.3.6 b', texto: 'Correcta medida de bulonería' },
        { cod: '4.3.7 a', texto: 'Aisladores AT y BT sin defectos' },
        { cod: '4.3.7 b', texto: 'Aisladores AT y BT correctamente posicionados' },
        { cod: '4.3.8 a', texto: 'Terminales AT y BT: Tuercas bien ajustadas' },
        { cod: '4.3.8 b', texto: 'Terminales bandera: bien ajustados y en la posición correcta' },
        { cod: '4.3.9 a', texto: 'Válvulas: Posición correcta' },
        { cod: '4.3.9 b', texto: 'Válvulas: Tengan teflón' },
        { cod: '4.3.9 c', texto: 'Válvulas: Restos de teflón cortados en forma prolija' },
        { cod: '4.3.10 a', texto: 'Tapas/Tapones: Correcto ajuste' },
        { cod: '4.3.10 b', texto: 'Tapas/Tapones: Tengan teflón' },
        { cod: '4.3.10 c', texto: 'Tapas/Tapones: Terminaciones de teflón prolijas' },
        { cod: '4.3.11', texto: 'Conmutador no esté torcido o flojo' },
        { cod: '4.3.12 a', texto: 'Visor: posición, rajaduras, deformaciones y exceso de presión' },
        { cod: '4.3.12 b', texto: 'Correcto Nivel de aceite' },
        { cod: '4.3.13', texto: 'Precinto y conector correctamente ubicados' },
        { cod: '4.3.14 a', texto: 'Correcta posición del vínculo entre tapa y cuba' },
        { cod: '4.3.14 b', texto: 'Bulones de maza ajustados y con sus arandelas' },
        { cod: '4.3.15', texto: 'Perforaciones del portaplacas' },
        { cod: '4.3.16', texto: 'Correcta ubicación/posición de calcomanías/identificaciones' },
      ],
    }],
  },
  pa_rural: {
    id: 'pa_rural', titulo: 'Control de calidad · Parte Activa (Rural)', ...RIT_MONT_RURAL,
    campos: CAMPOS_PA, requiereValidacion: false,
    secciones: [{
      titulo: 'Parte activa',
      items: [
        { cod: '4.1.1 a', texto: 'Núcleo cerrado y sin puntas separadas' },
        { cod: '4.1.1 b', texto: 'Núcleo sin deformaciones por a la fuerza del zuncho' },
        { cod: '4.1.2 a', texto: 'Correcto ajuste de tuercas de varillas' },
        { cod: '4.1.2 b', texto: 'Presencia de arandelas de seguridad' },
        { cod: '4.1.2 c', texto: 'Correcto ajuste de los zunchos del núcleo.' },
        { cod: '4.1.3 a', texto: 'Tamaño, posición y cantidad de Tacos' },
        { cod: '4.1.3 b', texto: 'Dirección de canales de los Tacos' },
        { cod: '4.1.4 a', texto: 'Conmutador: Correcto orden de las derivaciones' },
        { cod: '4.1.4 b', texto: 'Conmutador: Estado de los cables/alambres' },
        { cod: '4.1.4 c', texto: 'Conmutador: Calidad de la soldadura' },
        { cod: '4.1.5', texto: 'Distancia entre bobinas AT' },
        { cod: '4.1.6', texto: 'Distancia entre AT y núcleo' },
        { cod: '4.1.7', texto: 'Distancia entre núcleos' },
        { cod: '4.1.8', texto: 'Aislación entre chapón/prensayugo' },
        { cod: '4.1.9 a', texto: 'Principio', grupo: 'Aislación' },
        { cod: '4.1.9 b', texto: 'Final', grupo: 'Aislación' },
        { cod: '4.1.9 c', texto: 'Derivaciones', grupo: 'Aislación' },
        { cod: '4.1.9 d', texto: 'BT', grupo: 'Aislación' },
        { cod: '4.1.10', texto: 'Largo fase/s y neutro BT y ojal bien realizado' },
        { cod: '4.1.11', texto: 'Soldadura en BT' },
        { cod: '4.1.12', texto: 'Largo de las fases AT' },
        { cod: '4.1.13 a', texto: 'Terminal AT: Soldadura no este fría y porosa.' },
        { cod: '4.1.13 b', texto: 'Terminal AT: Alambres no estén marcados/cortados.' },
        { cod: '4.1.14', texto: 'Distancia principio/final/derivación al prensayugo' },
        { cod: '4.1.15 a', texto: 'Chapa maza: tamaño y espesor' },
        { cod: '4.1.15 b', texto: 'Chapa maza: ubicación en el núcleo' },
        { cod: '4.1.15 c', texto: 'Chapa maza: Aislación (en caso de que lleve)' },
        { cod: '4.1.16', texto: 'Control de relación final' },
      ],
    }],
  },
  enc_rural: {
    id: 'enc_rural', titulo: 'Control de calidad · Encubado (Rural)', ...RIT_MONT_RURAL,
    campos: CAMPOS_ENC, requiereValidacion: false,
    secciones: [{
      titulo: 'Encubado',
      items: [
        { cod: '4.2.1', texto: 'Control de megado final' },
        { cod: '4.2.2 a', texto: 'Correcto ajuste de Tuercas de las varillas' },
        { cod: '4.2.2 b', texto: 'Correcto ajuste de Tacos' },
        { cod: '4.2.3', texto: 'Interior de la cuba libre de suciedad' },
        { cod: '4.2.4', texto: 'Posición del conmutador' },
        { cod: '4.2.5 a', texto: 'Aisladores: Correcto asiento sobre el terminal.', grupo: 'Baja Tensión' },
        { cod: '4.2.5 b', texto: 'Aisladores: Correcta Ubicación.', grupo: 'Baja Tensión' },
        { cod: '4.2.5 c', texto: 'Aisladores: No se encuentren dañados.', grupo: 'Baja Tensión' },
        { cod: '4.2.5 d', texto: 'Terminales: Correcto ajuste Tuerca/Contratuerca.', grupo: 'Baja Tensión' },
        { cod: '4.2.5 e', texto: 'Juntas de pressphan: Cantidad correcta.', grupo: 'Baja Tensión' },
        { cod: '4.2.6', texto: 'Posición del terminal BT al núcleo y al prensayugo' },
        { cod: '4.2.7', texto: 'Distancia entre conmutador al núcleo y prensayugo' },
        { cod: '4.2.8', texto: 'Distancia entre la cuba/núcleo con AT/BT' },
        { cod: '4.2.9', texto: 'Nivel de aceite' },
      ],
    }],
  },
  final_rural: {
    id: 'final_rural', titulo: 'Control final (Rural)', ...RIT_MONT_RURAL,
    campos: [], requiereValidacion: false, esFinal: true,
    secciones: [{
      titulo: 'Control final',
      items: [
        { cod: '4.3.1', texto: 'Datos en placa identificatoria' },
        { cod: '4.3.2 a', texto: 'Libre de pérdidas en costuras' },
        { cod: '4.3.2 b', texto: 'Libre de pérdidas en sellado' },
        { cod: '4.3.2 c', texto: 'Libre de pérdidas en tapas/tapones' },
        { cod: '4.3.3 a', texto: 'Ubicación identificación de fases' },
        { cod: '4.3.3 b', texto: 'Correcto estampado del n°de serie' },
        { cod: '4.3.4', texto: 'Terminaciones de Pintura' },
        { cod: '4.3.5 a', texto: 'Prolijidad de las costuras' },
        { cod: '4.3.5 b', texto: 'Alineación/posición de las partes soldadas y ensambladas' },
        { cod: '4.3.6 a', texto: 'Correcto ajuste de bulones' },
        { cod: '4.3.6 b', texto: 'Correcta medida de bulonería' },
        { cod: '4.3.7 a', texto: 'Aisladores AT y BT sin defectos' },
        { cod: '4.3.7 b', texto: 'Aisladores AT y BT correctamente posicionados' },
        { cod: '4.3.8 a', texto: 'Terminales AT y BT: Tuercas bien ajustadas' },
        { cod: '4.3.8 b', texto: 'Terminales bandera: bien ajustados y en la posición correcta' },
        { cod: '4.3.9 a', texto: 'Válvulas: Posición correcta' },
        { cod: '4.3.9 b', texto: 'Válvulas: Tengan teflón' },
        { cod: '4.3.9 c', texto: 'Válvulas: Restos de teflón cortados en forma prolija' },
        { cod: '4.3.10 a', texto: 'Tapas/Tapones: Correcto ajuste' },
        { cod: '4.3.10 b', texto: 'Tapas/Tapones: Tengan teflón' },
        { cod: '4.3.10 c', texto: 'Tapas/Tapones: Terminaciones de teflón prolijas' },
        { cod: '4.3.11', texto: 'Conmutador firme y alineado' },
        { cod: '4.3.12', texto: 'Precinto y conector correctamente ubicados' },
        { cod: '4.3.13', texto: 'Conector Maza' },
        { cod: '4.3.14', texto: 'Perforaciones del portaplacas' },
        { cod: '4.3.15', texto: 'Ubicación de calcomanías e identificaciones' },
      ],
    }],
  },
}

// ============================================================
// v2.91 — LLENADO INTEGRAL O CON TANQUE: qué puntos van en cada uno.
//
// Un trafo es una cosa o la otra, y el catálogo lo dice en el nombre ("Tapa
// Distribucion con Tanque Expansion", "TTD … - Llenado Integral - …"). Los
// puntos de la otra variante salen marcados N/A solos; se pueden cambiar.
// Solo están los que la planilla separa por escrito (Herrería) y el visor con
// su nivel de aceite, que es del tanque. Confirmado por Lorenzo (24/12/2026):
// Llenado Integral no tiene tanque de expansión.
// ============================================================
export type Constructivo = 'llenado_integral' | 'tanque'
export const CONSTRUCTIVO_LABEL: Record<Constructivo, string> = { llenado_integral: 'Llenado Integral', tanque: 'Con tanque de expansión' }

const NO_VA: Partial<Record<FormularioId, Record<Constructivo, string[]>>> = {
  herr_tapa_tanque: {
    llenado_integral: ['4.1.9 a', '4.1.9 b', '4.1.9 c', '4.1.9 d'],
    tanque: ['4.1.8 a', '4.1.8 b'],
  },
  final_dist: { llenado_integral: ['4.3.12 a', '4.3.12 b'], tanque: [] },
}

/** Lee la variante del nombre. Manda el primer texto que la diga. */
export function constructivoDe(...textos: (string | undefined)[]): Constructivo | undefined {
  for (const t of textos) {
    if (/llenado\s+integral/i.test(t ?? '')) return 'llenado_integral'
    if (/tanque/i.test(t ?? '')) return 'tanque'
  }
  return undefined
}

export const dependeDelConstructivo = (id: FormularioId | undefined): boolean => !!id && !!NO_VA[id]
export const noVaEn = (id: FormularioId, c: Constructivo): string[] => NO_VA[id]?.[c] ?? []

export function formularioPorId(id: string | undefined): FormularioCalidad | undefined {
  return id ? FORMULARIOS_CALIDAD[id as FormularioId] : undefined
}

/** Todos los puntos de un formulario, en orden. */
export function itemsDe(f: FormularioCalidad): ItemCalidad[] {
  return f.secciones.flatMap((s) => s.items)
}
