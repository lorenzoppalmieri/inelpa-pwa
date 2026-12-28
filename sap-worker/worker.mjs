// ============================================================
// WORKER DE SAP — movimientos de producción PWA -> SAP B1 (v2.73)
//
// Corre en una PC de INELPA con salida a internet y la IP pública habilitada en el Service Layer.
// Cada N segundos:
//   1. pide a Supabase (Edge Function sap-movimientos) los recibos pendientes;
//   2. por cada uno: lee la OF en SAP, emite los componentes manuales (caso B)
//      y hace el recibo de producción (caso A);
//   3. informa el resultado (N° de documento de SAP, o el error).
//
// Uso (desde esta carpeta):
//   node worker.mjs                    -> queda corriendo
//   node worker.mjs --una-vez          -> una pasada y termina (para el Programador de tareas)
//   node worker.mjs --probar-conexion  -> prueba Supabase y SAP, sin mandar nada
//
// Configuración: config.json (copiar de config.example.json). NO se sube al
// repositorio: tiene la clave de SAP y el token del worker. Ver README.md.
// ============================================================
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { ServiceLayer } from './serviceLayer.mjs'
import { explicarError } from './logica.mjs'
import { tomarCandado } from './candado.mjs'
import { leerComponentes, leerNombres } from './componentes.mjs'
import { procesar } from './proceso.mjs'

const DIR = path.dirname(fileURLToPath(import.meta.url))
const ARGS = new Set(process.argv.slice(2))
// Versión del código del worker: sale en la primera línea del log para saber
// qué código está corriendo (un worker abierto desde antes sigue con el viejo).
const VERSION_WORKER = '3.00 (28/12: si el lote no existe, dice cuáles hay en SAP)'
const espera = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------- configuración y log ----------------
function cargarConfig() {
  const ruta = process.env.SAP_WORKER_CONFIG || path.join(DIR, 'config.json')
  if (!fs.existsSync(ruta)) {
    console.error(`Falta ${ruta}. Copiá config.example.json como config.json y completalo (ver README.md).`)
    process.exit(2)
  }
  // Se quita el BOM: el Bloc de notas y PowerShell 5.1 lo agregan al guardar en UTF-8
  // y JSON.parse falla con "Unexpected token".
  const cfg = JSON.parse(fs.readFileSync(ruta, 'utf8').replace(/^﻿/, ''))
  // Los secretos también pueden venir por variable de entorno.
  if (process.env.SAP_CLAVE) cfg.sapClave = process.env.SAP_CLAVE
  if (process.env.SAP_WORKER_TOKEN) cfg.workerToken = process.env.SAP_WORKER_TOKEN
  const faltan = ['supabaseFunctionsUrl', 'workerToken', 'sapUrl', 'sapCompanyDB', 'sapUsuario', 'sapClave']
    .filter((k) => !cfg[k] || String(cfg[k]).includes('PEGAR'))
  if (faltan.length) {
    console.error(`config.json incompleto: ${faltan.join(', ')}`)
    process.exit(2)
  }
  cfg.intervaloSegundos = Math.max(10, Number(cfg.intervaloSegundos) || 30)
  cfg.nombreWorker = cfg.nombreWorker || os.hostname()
  return cfg
}

function crearLog() {
  const dir = path.join(DIR, 'logs')
  fs.mkdirSync(dir, { recursive: true })
  return (linea) => {
    const ahora = new Date()
    const texto = `${ahora.toLocaleString('es-AR', { hour12: false })} | ${linea}`
    console.log(texto)
    try { fs.appendFileSync(path.join(dir, `worker-${ahora.toLocaleDateString('en-CA')}.log`), texto + os.EOL) } catch { /* sin log en disco: sigue */ }
  }
}

// ---------------- puente con Supabase ----------------
async function puente(cfg, cuerpo) {
  try {
    const r = await fetch(`${cfg.supabaseFunctionsUrl.replace(/\/+$/, '')}/sap-movimientos`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.workerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cuerpo),
      signal: AbortSignal.timeout(30000),
    })
    let data = null
    try { data = await r.json() } catch { /* sin cuerpo */ }
    return { status: r.status, data }
  } catch (e) {
    return { status: 0, data: { error: e instanceof Error ? e.message : String(e) } }
  }
}

// ---------------- ciclo ----------------
async function pasada(cfg, sl, log) {
  const t = await puente(cfg, { accion: 'tomar', limite: 5, worker: cfg.nombreWorker, emisiones: true })
  if (t.status !== 200) {
    log(`Supabase no respondió bien al pedir la cola (HTTP ${t.status}): ${JSON.stringify(t.data).slice(0, 300)}`)
    return 0
  }
  const movs = Array.isArray(t.data?.movimientos) ? t.data.movimientos : []
  for (const mov of movs) {
    log(`${mov.tipo === 'emision' ? 'EMISIÓN' : 'RECIBO'} OF ${mov.docNum ?? mov.docEntry} · ${mov.itemCode} x ${mov.cantidad}${mov.lote ? ` lote ${mov.lote}` : ''}${mov.serie ? ` serie ${mov.serie}` : ''} (intento ${mov.intentos})`)
    let rep
    sl.tomarTraza() // v2.83: la traza arranca limpia para cada movimiento
    try {
      rep = await procesar(sl, mov, log)
    } catch (e) {
      rep = { resultado: 'reintentar', errorCodigo: 'WORKER', errorMensaje: `Error del worker: ${e instanceof Error ? e.message : String(e)}` }
    }
    // v2.83: cada llamada a SAP de este intento (payload + respuesta exacta) queda en
    // la base (sap_mov_intentos) y se ve en Planificación → Envíos a SAP. Sin el /Login.
    const traza = sl.tomarTraza()
    for (const t of traza) {
      if (t.metodo === 'POST') log(`  ${t.metodo} ${t.ruta} -> HTTP ${t.status}${t.respuesta?.DocNum ? ` · DocNum ${t.respuesta.DocNum}` : ''}`)
    }
    log(`  -> ${rep.resultado}${rep.sapDocNum ? ` · ${mov.tipo === 'emision' ? 'emisión' : 'recibo'} DocNum ${rep.sapDocNum}` : ''}${rep.errorMensaje ? ` · ${rep.errorMensaje}` : ''}`)
    const inf = await puente(cfg, { accion: 'resultado', id: mov.id, ...rep, traza })
    if (inf.status !== 200) log(`  !! no se pudo informar el resultado a Supabase (HTTP ${inf.status}). El movimiento vuelve a la cola en 10 minutos y se verificará en SAP.`)
  }
  return movs.length
}

// v2.93: le cuenta a la PWA qué componentes manuales con lote tiene cada OF en curso.
const cacheArticulos = new Map()
let avisoLectura = ''
async function leerOfs(cfg, sl, log) {
  const t = await puente(cfg, { accion: 'ofs_a_leer' })
  if (t.status !== 200) {
    // Falta el SQL o la función v2.93: se avisa una vez y los envíos siguen igual.
    const aviso = `No se pudieron pedir las OF para leer sus componentes (HTTP ${t.status}).`
    if (t.status && aviso !== avisoLectura) { avisoLectura = aviso; log(aviso) }
    return
  }
  avisoLectura = ''
  const ofs = Array.isArray(t.data?.ofs) ? t.data.ofs : []
  let n = 0
  for (const o of ofs) {
    const lineas = await leerComponentes(sl, o.docEntry, cacheArticulos)
    if (!lineas) { log(`SAP no contestó los componentes de la OF ${o.docNum ?? o.docEntry}: se reintenta.`); break }
    const g = await puente(cfg, { accion: 'of_componentes', docEntry: o.docEntry, lineas })
    if (g.status === 200) n++
  }
  sl.tomarTraza()
  if (n) log(`Componentes manuales leídos de SAP: ${n} OF.`)
}

// v2.96: completa las descripciones que faltan. Cada 10 minutos.
const sinNombre = new Set()
let proximosNombres = 0
async function completarNombres(cfg, sl, log) {
  if (Date.now() < proximosNombres) return
  proximosNombres = Date.now() + 10 * 60 * 1000
  const t = await puente(cfg, { accion: 'nombres_faltantes' })
  const codigos = t.status === 200 && Array.isArray(t.data?.codigos) ? t.data.codigos : []
  const nombres = await leerNombres(sl, codigos, sinNombre)
  sl.tomarTraza()
  const n = Object.keys(nombres).length
  if (!n) return
  const g = await puente(cfg, { accion: 'nombres', nombres })
  log(g.status === 200 ? `Descripciones de materiales completadas desde SAP: ${n}.` : `No se pudieron guardar las descripciones (HTTP ${g.status}).`)
}

async function probarConexion(cfg, sl, log) {
  log(`Worker ${VERSION_WORKER}`)
  log('1) Supabase (Edge Function sap-movimientos)...')
  const p = await puente(cfg, { accion: 'ping' })
  if (p.status === 400) log('   OK: la función responde y el token del worker es correcto.')
  else if (p.status === 401) log('   ERROR: token del worker incorrecto (revisar workerToken y el secreto SAP_WORKER_TOKEN en Supabase).')
  else log(`   ERROR: HTTP ${p.status} ${JSON.stringify(p.data).slice(0, 300)}`)

  log(`2) SAP Service Layer (${cfg.sapUrl}, base ${cfg.sapCompanyDB}, usuario ${cfg.sapUsuario})...`)
  const l = await sl.login()
  if (l.status !== 200) {
    log(`   ERROR al iniciar sesión: ${explicarError(l.status, l.data)}`)
    log('   Si dice "Sin conexión": la PC no llega al Service Layer (internet / DNS / firewall).')
    log('   Si dice "Acceso bloqueado (HTTP 403)": la IP pública de esta PC no está habilitada; la habilita ALAMO / Seidor.')
    log('   Si menciona certificado (self signed / unable to verify): ver "Certificado" en README.md.')
    return
  }
  log('   OK: sesión iniciada.')
  const r = await sl.pedir('GET', '/ProductionOrders?$top=1&$select=AbsoluteEntry,DocumentNumber,ProductionOrderStatus&$orderby=AbsoluteEntry desc')
  if (r.status === 200) log(`   OK: lectura de OF (última: ${JSON.stringify(r.data?.value?.[0] ?? null)}).`)
  else log(`   ERROR al leer OF: ${explicarError(r.status, r.data)}`)
  await sl.logout()
}

// Un solo worker por PC (ver candado.mjs).
function asegurarUnico(log) {
  const c = tomarCandado(path.join(DIR, 'worker.lock'))
  if (!c.ok) { log(`Ya hay un worker corriendo (pid ${c.pid}). Este termina.`); process.exit(0) }
  process.on('exit', c.soltar)
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => process.exit(0))
  return c
}

async function main() {
  const cfg = cargarConfig()
  const log = crearLog()
  const sl = new ServiceLayer({
    url: cfg.sapUrl, companyDB: cfg.sapCompanyDB, usuario: cfg.sapUsuario, clave: cfg.sapClave,
    tlsInseguro: !!cfg.tlsInseguro, caCertificado: cfg.caCertificado || undefined, log,
  })

  if (ARGS.has('--probar-conexion')) { await probarConexion(cfg, sl, log); return }

  const candado = asegurarUnico(log)
  if (ARGS.has('--una-vez')) {
    log(`Worker ${VERSION_WORKER} · una pasada`)
    const n = await pasada(cfg, sl, log)
    log(`Pasada terminada: ${n} movimiento(s).`)
    await sl.logout()
    return
  }

  log(`Worker ${VERSION_WORKER} iniciado en ${cfg.nombreWorker}: revisa la cola cada ${cfg.intervaloSegundos} s.`)
  for (;;) {
    // La PC estuvo suspendida y otro worker tomó el lugar: este se retira.
    if (!candado.esMio()) { log('Otro worker tomó el candado. Este termina.'); process.exit(0) }
    try {
      // Mientras haya trabajo, sigue sin esperar; si no, duerme el intervalo.
      const n = await pasada(cfg, sl, log)
      if (n === 0) { await leerOfs(cfg, sl, log); await completarNombres(cfg, sl, log) }
      if (n === 0) await espera(cfg.intervaloSegundos * 1000)
    } catch (e) {
      log(`Error inesperado: ${e instanceof Error ? e.message : String(e)}`)
      await espera(cfg.intervaloSegundos * 1000)
    }
  }
}

main()
