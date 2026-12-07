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
    this.agente = new https.Agent({
      keepAlive: true,
      rejectUnauthorized: !cfg.tlsInseguro,
      ca: cfg.caCertificado ? fs.readFileSync(cfg.caCertificado) : undefined,
    })
  }

  /** Request crudo. Nunca tira por errores HTTP: devuelve { status, data }. status 0 = sin respuesta (red). */
  crudo(metodo, ruta, cuerpo) {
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
    this.cookies = ''
    const r = await this.crudo('POST', '/Login', {
      CompanyDB: this.cfg.companyDB, UserName: this.cfg.usuario, Password: this.cfg.clave,
    })
    if (r.status !== 200) return r
    this.cookies = r.setCookie.map((c) => c.split(';')[0]).filter((c) => /^(B1SESSION|ROUTEID)=/i.test(c)).join('; ')
    this.log(`SAP: sesión iniciada (vence a los ${r.data?.SessionTimeout ?? '?'} minutos sin uso)`)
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
      const l = await this.login()
      if (l.status !== 200) return l
      r = await this.crudo(metodo, ruta, cuerpo)
    }
    return r
  }

  async logout() {
    if (!this.cookies) return
    await this.crudo('POST', '/Logout')
    this.cookies = ''
  }
}
