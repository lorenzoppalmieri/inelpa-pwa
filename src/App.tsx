import { useAuth } from './auth/AuthContext'
import { esSuperAdmin, esSoloLectura } from './auth/roles'
import Login from './components/Login'
import Layout from './components/Layout'
import OperarioView from './components/operario/OperarioView'
import DashboardView from './components/dashboard/DashboardView'
import LogisticaView from './components/dashboard/LogisticaView'
import LaboratorioView from './components/laboratorio/LaboratorioView'
import AdminLayout from './components/admin/AdminLayout'
import SGOView from './components/sgo/SGOView'
import MantenimientoView from './mantenimiento/MantenimientoView'
import DisenoView from './components/diseno/DisenoView'
import { setSoloLecturaSGO, setModoSoloLectura } from './sync/syncEngine'
import LimiteError from './components/ui/LimiteError'
import BannerCompetir from './components/competir/BannerCompetir'
import type { Rol } from './types'

// v2.77: banner "¡Multipliquemos para poder competir!" en las vistas de los
// colaboradores. SGO y Diseño quedan afuera (no se pidió). El super admin lo ve
// dentro de su layout (AdminLayout).
const ROLES_BANNER_COMPETIR: Rol[] = ['operario', 'logistica', 'laboratorio', 'mantenimiento', 'mant_tecnico', 'encargado', 'planificador']

// Ruteo por rol: operario ve su panel de planta; logistica ve la vista de solo
// lectura (Gantt + alertas de material); encargado y planificador ven el dashboard.
// v1.43: Planificación/Gerencia (super admin) ve el layout de ERP con menú lateral
// para navegar entre los módulos de las demás áreas. El resto NO lo ve.
export default function App() {
  const { usuario, cargando } = useAuth()
  // v2.39: Diseño consulta SGO pero no escribe. Se fija en cada render según
  // quién está logueado (si se cambia de usuario, se vuelve a calcular).
  setSoloLecturaSGO(usuario?.rol === 'diseno')
  // v2.41: y en todo lo demás también (red de seguridad en la cola de sync).
  setModoSoloLectura(esSoloLectura(usuario))

  if (cargando) return <div className="login-wrap"><div className="meta">Cargando...</div></div>
  if (!usuario) return <Login />

  // Super admin: layout de ERP (sidebar + contenedor dinámico).
  if (esSuperAdmin(usuario)) {
    return <Layout><AdminLayout /></Layout>
  }

  return (
    <Layout>
      {/* En la tablet del operario arranca plegado: no tapa botones ni cronómetro. */}
      {ROLES_BANNER_COMPETIR.includes(usuario.rol) && <BannerCompetir plegadoPorDefecto />}
      <LimiteError key={usuario.id} nombre="esta pantalla">
      {usuario.rol === 'operario' ? <OperarioView />
        : usuario.rol === 'logistica' ? <LogisticaView />
        : usuario.rol === 'laboratorio' ? <LaboratorioView />
        : usuario.rol === 'sgo' ? <SGOView />
        : usuario.rol === 'mantenimiento' || usuario.rol === 'mant_tecnico' ? <MantenimientoView />
        : usuario.rol === 'diseno' ? <DisenoView />
        : <DashboardView />}
      </LimiteError>
    </Layout>
  )
}
