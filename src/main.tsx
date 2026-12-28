import React from 'react'
import ReactDOM from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import App from './App'
import AvisoEntorno from './components/AvisoEntorno'
import { ES_ENTORNO_PRUEBA } from './lib/entorno'
import { instalarRegistroGlobal, registrarError } from './lib/registroErrores'
import LimiteError from './components/ui/LimiteError'
import { AuthProvider } from './auth/AuthContext'
import { purgarDemo, ensureCatalogo } from './db/seed'
import { recargarFeriadosCalendario, recargarAusenciasCalendario, recargarCortesLuz } from './sync/syncEngine'
import './index.css'

// Service Worker (Offline-First). registerType 'autoUpdate' -> aplica la nueva
// version automaticamente; immediate registra al cargar para que la tablet quede
// lista para abrir sin red cuanto antes. No bloquea el arranque de la app.
registerSW({ immediate: true })

// v2.67: registro automático de errores (ver lib/registroErrores.ts).
instalarRegistroGlobal()

// HOTFIX lunes: NO se siembran datos demo (causaban "tareas fantasma"). El sistema
// muestra SOLO datos reales de Supabase (fetch inicial + Realtime). Ademas se
// purgan los registros demo que hayan quedado en tablets de versiones anteriores.
// El catalogo MAESTRO (modelos + componentes) se siembra SIEMPRE: es data estatica
// standalone que no viene del fetch inicial.
// v1.17: cargar feriados (de Dexie) al motor de calendario antes de renderizar,
// para que el Gantt/planificacion respeten dias no laborables incluso offline.
// v2.04: las ausencias también se cargan ANTES de renderizar. Si no, la primera
// pantalla se dibuja contando días en los que el colaborador no vino.
const arranque = purgarDemo().then(ensureCatalogo)
  .then(recargarFeriadosCalendario).then(recargarAusenciasCalendario).then(recargarCortesLuz)

// v2.42: en el entorno de prueba, la pestaña del navegador también lo dice.
if (ES_ENTORNO_PRUEBA) document.title = `[PRUEBA] ${document.title}`

// v2.88: si falla la preparación de la base local, la app abre igual (antes: pantalla en blanco).
arranque.catch((e) => registrarError('pantalla', 'Falló el arranque de la base local', e)).then(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <AvisoEntorno />
      <LimiteError nombre="la aplicación">
        <AuthProvider>
          <App />
        </AuthProvider>
      </LimiteError>
    </React.StrictMode>,
  )
})
