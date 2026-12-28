// ============================================================
// CANDADO DEL WORKER (22/12/2026): uno solo por PC.
//
// Antes se miraba si el número de proceso guardado seguía vivo. Si la ventana se
// cerraba o la PC se reiniciaba, worker.lock quedaba en el disco y Windows podía
// darle ese mismo número a OTRO programa: el worker creía que ya había uno
// corriendo y no arrancaba más. Ahora el candado se "toca" cada 30 s: si hace
// más de 3 minutos que nadie lo toca, quedó de un worker muerto y se ignora.
// ============================================================
import fs from 'node:fs'

export const VENCE_MS = 3 * 60 * 1000
const TOCAR_MS = 30 * 1000

/** Devuelve { ok: true, esMio, soltar } o { ok: false, pid } si hay otro worker vivo. */
export function tomarCandado(ruta, { pid = process.pid, ahora = () => Date.now() } = {}) {
  const leer = () => { try { return Number(fs.readFileSync(ruta, 'utf8')) } catch { return 0 } }
  const dueno = leer()
  if (dueno && dueno !== pid) {
    let edad = Infinity
    try { edad = ahora() - fs.statSync(ruta).mtimeMs } catch { /* se borró recién */ }
    if (edad < VENCE_MS) return { ok: false, pid: dueno }
  }
  fs.writeFileSync(ruta, String(pid))
  const esMio = () => leer() === pid
  const latido = setInterval(() => {
    if (!esMio()) return
    try { fs.utimesSync(ruta, new Date(), new Date()) } catch { /* se reintenta en 30 s */ }
  }, TOCAR_MS)
  latido.unref()
  const soltar = () => {
    clearInterval(latido)
    if (esMio()) { try { fs.unlinkSync(ruta) } catch { /* nada */ } }
  }
  return { ok: true, esMio, soltar }
}
