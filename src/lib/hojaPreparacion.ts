import type { MaterialCalculado } from './materiales'
import { formatoCantidad } from './materiales'

// ============================================================
// v2.97 — HOJA DE PREPARACIÓN DE MATERIALES (se imprime y viaja con el material)
//
// Pedido de Lorenzo (28/12/2026): el control es FÍSICO. Los casilleros se tildan
// con lapicera: uno el pañolero al preparar, otro el encargado al recibir. No se
// guardan en la PWA. Una copia, que vuelve firmada a Logística.
//
// Las páginas se cortan acá y no en el navegador: así cada hoja lleva la OF y
// "Hoja 1 de 2" (si se imprimen varios pedidos juntos, cada uno numera lo suyo)
// y las firmas nunca quedan partidas.
// ============================================================

export interface PedidoImpreso {
  of?: string
  titulo: string
  cantidad: number
  estacion: string
  sector: string
  arranque: string
  prepara?: string
  nroSerie?: string
  complemento?: boolean
  materiales: MaterialCalculado[]
  /** Códigos que llevan lote, con el lote si ya se cargó en la PWA ('' = a completar). */
  lotes: Map<string, string>
}

type Fila = { grupo: string } | { m: MaterialCalculado }

/** Renglones que entran en una hoja A4: la última deja lugar para comentarios y firmas. */
export const FILAS_HOJA = 27
export const FILAS_ULTIMA = 18

/** Semielaborados e insumos por separado: se buscan en lugares distintos. */
export function filasAgrupadas(materiales: MaterialCalculado[]): Fila[] {
  const semis = materiales.filter((m) => m.esSemielaborado)
  const insumos = materiales.filter((m) => !m.esSemielaborado)
  return [
    ...(semis.length ? [{ grupo: `Semielaborados (${semis.length})` }, ...semis.map((m) => ({ m }))] : []),
    ...(insumos.length ? [{ grupo: `Insumos (${insumos.length})` }, ...insumos.map((m) => ({ m }))] : []),
  ]
}

export function paginar(filas: Fila[]): Fila[][] {
  const hojas: Fila[][] = []
  let resto = filas
  while (resto.length > FILAS_ULTIMA) {
    // Si entra en una hoja sin firmas pero no con ellas, igual se deja algo para la última.
    let n = Math.min(FILAS_HOJA, resto.length - 1)
    if ('grupo' in resto[n - 1]) n--          // un título de grupo no queda solo al pie
    hojas.push(resto.slice(0, n))
    resto = resto.slice(n)
  }
  hojas.push(resto)
  return hojas
}

const esc = (x: unknown) => String(x ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function hoja(p: PedidoImpreso, filas: Fila[], n: number, total: number, impreso: string): string {
  const cuerpo = filas.map((f) => 'grupo' in f
    ? `<tr class="grupo"><td colspan="6">${esc(f.grupo)}</td></tr>`
    : `<tr><td class="c"><i></i></td><td class="c"><i></i></td><td class="cod">${esc(f.m.codigo)}</td>
       <td><div class="desc">${esc(f.m.nombre === f.m.codigo ? '' : f.m.nombre)}</div></td>
       <td class="num">${esc(formatoCantidad(f.m.cantidad))} ${esc(f.m.unidad)}</td>
       <td class="lote">${p.lotes.has(f.m.codigo) ? esc(p.lotes.get(f.m.codigo)) || '<span class="linea"></span>' : '—'}</td></tr>`).join('')
  const firma = (t: string) => `<div class="firma"><b>${t}</b><p>Firma</p><p>Aclaración</p><p>Fecha y hora</p></div>`
  return `<section>
  <header><div><h1>Preparación de materiales</h1><h2>${p.of ? `OF ${esc(p.of)} · ` : ''}${esc(p.titulo)}</h2></div>
    <img src="/logo.png" alt="INELPA" onerror="this.remove()"></header>
  <div class="datos">
    <div>Destino: <b>${esc(p.estacion)}</b> (${esc(p.sector)})</div>
    <div>Cantidad: <b>${esc(formatoCantidad(p.cantidad))}</b>${p.complemento ? ' · <b>COMPLEMENTO</b>' : ''}</div>
    <div>Arranque previsto: <b>${esc(p.arranque)}</b>${p.nroSerie ? ` · Serie: <b>${esc(p.nroSerie)}</b>` : ''}</div>
    <div>Prepara: <b>${esc(p.prepara ?? '')}</b></div>
  </div>
  <table><thead><tr><th class="c">Prep.</th><th class="c">Recib.</th><th>Código</th><th>Descripción</th><th class="num">Cantidad</th><th>Lote</th></tr></thead><tbody>${cuerpo}</tbody></table>
  ${n === total ? `<div class="coment"><b>Comentarios</b><p></p><p></p><p></p></div>
  <div class="firmas">${firma('Preparó (Logística)')}${firma('Recibió conforme (Encargado del área)')}</div>` : '<div class="sigue">Continúa en la hoja siguiente</div>'}
  <footer><span>Impreso ${esc(impreso)}</span><span>${p.of ? `OF ${esc(p.of)} · ` : ''}${esc(p.estacion)}</span><span>Hoja ${n} de ${total}</span></footer>
</section>`
}

const CSS = `@page{size:A4 portrait;margin:0}*{box-sizing:border-box}body{margin:0;color:#000;background:#fff;font:10.5pt Arial,Helvetica,sans-serif}
section{position:relative;width:210mm;height:296mm;padding:10mm 11mm;overflow:hidden;break-after:page}section:last-child{break-after:auto}
header{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:.6mm solid #000;height:17mm}
header img{max-height:13mm;max-width:45mm;filter:grayscale(1)}h1{font-size:10.5pt;margin:0 0 1mm;font-weight:400}h2{font-size:14pt;margin:0;max-height:12mm;overflow:hidden;line-height:6mm}
.datos{display:grid;grid-template-columns:3fr 2fr;gap:1mm 4mm;margin:2.5mm 0 3mm;height:11mm;font-size:10pt}
table{width:100%;border-collapse:collapse;table-layout:fixed}th{font-size:9pt;text-align:left;border-bottom:.4mm solid #000;height:7mm}
td{height:8mm;padding:0 1.5mm;border-bottom:.2mm solid #999;vertical-align:middle}th{padding:0 1.5mm}
th:nth-child(1),th:nth-child(2){width:14mm}th:nth-child(3){width:31mm}th:nth-child(5){width:23mm}th:nth-child(6){width:36mm}
.c{text-align:center}.c i{display:inline-block;width:5mm;height:5mm;border:.4mm solid #000;vertical-align:middle}.num{text-align:right;white-space:nowrap}
.cod{font-size:9pt}.desc{font-size:9.5pt;line-height:3.7mm;max-height:7.4mm;overflow:hidden}.lote{font-size:9pt;overflow:hidden}.linea{display:block;border-bottom:.3mm solid #000;height:5mm}
.grupo td{height:8mm;font-weight:700;background:#e6e6e6;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.coment{margin-top:5mm}.coment p{border-bottom:.2mm solid #000;height:7.5mm;margin:0}
.firmas{display:grid;grid-template-columns:1fr 1fr;gap:10mm;margin-top:6mm}.firma p{border-bottom:.2mm solid #000;margin:0;height:9mm;padding-top:4.5mm;font-size:8.5pt}.firma p:first-of-type{height:14mm;padding-top:9.5mm}
.sigue{text-align:right;margin-top:2mm;font-style:italic;font-size:9pt}footer{position:absolute;left:11mm;right:11mm;bottom:7mm;display:flex;justify-content:space-between;font-size:8.5pt}`

export function hojasPreparacionHtml(pedidos: PedidoImpreso[], impreso: string): string {
  const cuerpo = pedidos.map((p) => {
    const hojas = paginar(filasAgrupadas(p.materiales))
    return hojas.map((f, i) => hoja(p, f, i + 1, hojas.length, impreso)).join('')
  }).join('')
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Preparación de materiales</title><style>${CSS}</style></head><body>${cuerpo}</body></html>`
}

/** Imprime sin salir de la pantalla ni abrir ventanas (los bloqueadores no molestan). */
export function imprimirHtml(html: string): void {
  const marco = document.createElement('iframe')
  marco.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0'
  marco.srcdoc = html
  marco.onload = () => {
    const w = marco.contentWindow
    if (!w) return
    w.onafterprint = () => setTimeout(() => marco.remove(), 500)
    w.focus()
    w.print()
  }
  document.body.appendChild(marco)
}
