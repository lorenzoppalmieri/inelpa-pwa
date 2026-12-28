// ============================================================
// CLIENTE DEL SERVICE LAYER DE SAP B1 (v2.73) — solo módulos de Node.
//
// Sesión: POST /Login devuelve las cookies B1SESSION (y ROUTEID si hay
// balanceo). Se reutilizan en cada request. Si SAP dice que la sesión venció
// (30 minutos sin uso por defecto) se hace /Login de nuevo y se repite UNA vez.
//
// TLS: el Service Layer suele tener un certificado propio (autofirmado). Se
// configura en config.json: "caCertificado" (ruta al .pem, lo correcto) o
// "tlsInseguro": true (solo para probar dentro de la red de SAP).
// ============================================================
import https from 'node:https'
import fs from 'node:fs'
import { clasificarError } from './logica.mjs'

export class ServiceLayer {
  /**
   * @param {{ url: string, companyDB: string, usuario: string, clave: string,
   *           tlsInseguro?: boolean, caCertificado?: string, timeoutMs?: number,
   *           log?: (s: string) => void }} cfg
   */
  constructor(cfg) {
    this.base = cfg.url.replace(/\/+$/, '')
    this.cfg = cfg
    this.log = cfg.log ?? (() => {})
    this.cookies = ''
    // v2.83: TODAS las cookies que manda el servidor (B1SESSION, ROUTEID y las del
    // balanceador / Cloudflare de Seidor). Antes se guardaban solo B1SESSION y
    // ROUTEID: si el balanceador usa otra cookie de afinidad, el POST siguiente
    // puede caer en otro nodo y SAP lo rechaza como "sesión inválida".
    this.jar = new Map()
    // v2.83: registro de cada llamada (sin el /Login) para guardarlo en la base.
    this.traza = []
    this.agente = new https.Agent({
      keepAlive: true,
      rejectUnauthorized: !cfg.tlsInseguro,
      ca: cfg.caCertificado ? fs.readFileSync(cfg.caCertificado) : undefined,
    })
  }

  /** Cookies del jar en formato de header. */
  get cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ')
  }

  /** Guarda las Set-Cookie de una respuesta (por nombre: la nueva pisa a la vieja). */
  guardarCookies(setCookie) {
    for (const c of setCookie ?? []) {
      const par = String(c).split(';')[0]
      const i = par.indexOf('=')
      if (i <= 0) continue
      const nombre = par.slice(0, i).trim()
      const valor = par.slice(i + 1).trim()
      if (valor === '' || /max-age=0|expires=thu, 01 jan 1970/i.test(c)) this.jar.delete(nombre)
      else this.jar.set(nombre, valor)
    }
    this.cookies = this.cookieHeader
  }

  /** Devuelve y vacía la traza acumulada (una por movimiento). */
  tomarTraza() {
    const t = this.traza
    this.traza = []
    return t
  }

  /** Request crudo. Nunca tira por errores HTTP: devuelve { status, data }. status 0 = sin respuesta (red). */
  async crudo(metodo, ruta, cuerpo) {
    const t0 = Date.now()
    const r = await this.crudoSinTraza(metodo, ruta, cuerpo)
    this.guardarCookies(r.setCookie)
    // Nunca el /Login ni el /Logout: el cuerpo del login lleva la clave.
    if (!/^\/?log(in|out)/i.test(ruta)) {
      this.traza.push({ metodo, ruta, payload: cuerpo ?? null, status: r.status, respuesta: r.data, ms: Date.now() - t0 })
      if (this.traza.length > 40) this.traza.shift()
    }
    return r
  }

  crudoSinTraza(metodo, ruta, cuerpo) {
    const url = new URL(this.base + ruta)
    const datos = cuerpo === undefined ? undefined : Buffer.from(JSON.stringify(cuerpo), 'utf8')
    return new Promise((resolve) => {
      const req = https.request(url, {
        method: metodo,
        agent: this.agente,
        timeout: this.cfg.timeoutMs ?? 60000,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Accept: 'application/json',
          // El Service Layer está detrás de Cloudflare: un request sin User-Agent
          // puede tomarse como bot y bloquearse.
          'User-Agent': 'inelpa-sap-worker/1.0 (+PWA INELPA)',
          ...(datos ? { 'Content-Length': datos.length } : {}),
          ...(this.cookies ? { Cookie: this.cookies } : {}),
        },
      }, (res) => {
        const partes = []
        res.on('data', (c) => partes.push(c))
        res.on('end', () => {
          const texto = Buffer.concat(partes).toString('utf8')
          let data = null
          try { data = texto ? JSON.parse(texto) : null } catch { data = { error: { message: texto.slice(0, 500) } } }
          resolve({ status: res.statusCode ?? 0, data, setCookie: res.headers['set-cookie'] ?? [] })
        })
      })
      req.on('timeout', () => req.destroy(new Error('timeout')))
      req.on('error', (e) => resolve({ status: 0, data: { error: { message: `Sin conexión con SAP: ${e.message}` } }, setCookie: [] }))
      if (datos) req.write(datos)
      req.end()
    })
  }

  /** POST /Login. Guarda las cookies de sesión. La clave nunca se escribe en el log. */
  async login() {
    this.jar.clear()
    this.cookies = ''
    const r = await this.crudo('POST', '/Login', {
      CompanyDB: this.cfg.companyDB, UserName: this.cfg.usuario, Password: this.cfg.clave,
    })
    if (r.status !== 200) { this.jar.clear(); this.cookies = ''; return r }
    if (!this.jar.has('B1SESSION')) {
      this.log('SAP: el /Login respondió 200 pero sin cookie B1SESSION; las llamadas siguientes van a fallar por sesión.')
    }
    this.log(`SAP: sesión iniciada (vence a los ${r.data?.SessionTimeout ?? '?'} minutos sin uso; cookies: ${[...this.jar.keys()].join(', ')})`)
    return r
  }

  /** Request con sesión: si no hay, hace /Login; si venció, la renueva y repite una vez. */
  async pedir(metodo, ruta, cuerpo) {
    if (!this.cookies) {
      const l = await this.login()
      if (l.status !== 200) return l
    }
    let r = await this.crudo(metodo, ruta, cuerpo)
    if (r.status !== 200 && r.status !== 201 && r.status !== 204 && clasificarError(r.status, r.data) === 'sesion') {
      this.log('SAP: la sesión venció, se vuelve a iniciar')
      // Renovar la sesión es normal (vence a los 30 min): ese 401 no va al detalle
      // que ve Planificación, donde parecía la causa del error.
      this.traza.pop()
      const l = await this.login()
      if (l.status !== 200) return l
      r = await this.crudo(metodo, ruta, cuerpo)
    }
    return r
  }

  async logout() {
    if (!this.cookies) return
    await this.crudo('POST', '/Logout')
    this.jar.clear()
    this.cookies = ''
  }
}
