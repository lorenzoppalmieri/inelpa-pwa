import { Component, type ErrorInfo, type ReactNode } from 'react'
import { registrarError } from '../../lib/registroErrores'

// ============================================================
// v2.88 — UN ERROR EN UNA PANTALLA NO TIRA TODA LA APP.
//
// Sin esto, React desmonta TODO ante un error al dibujar: la tablet queda en
// blanco y el operario no puede hacer nada. Con esto, el error queda encerrado
// en su módulo (o en su tarjeta), se avisa en criollo y se puede reintentar.
// Lo cargado no corre riesgo: vive en la base local y en la cola de subida.
//
// React NO manda estos errores a window.onerror cuando hay un límite, así que
// se anotan acá en el registro automático (errores_app).
// ============================================================
interface Props {
  children: ReactNode
  /** Qué parte es, para el cartel y para el registro. */
  nombre: string
  /** Versión chica, para una tarjeta dentro de una lista. */
  compacto?: boolean
}

export default class LimiteError extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    registrarError('pantalla', `[${this.props.nombre}] ${error?.message ?? String(error)}`,
      `${error?.stack ?? ''}\n${info.componentStack ?? ''}`)
  }

  render() {
    if (!this.state.error) return this.props.children
    const { nombre, compacto } = this.props
    return (
      <div className="card" role="alert" style={{ borderLeft: '6px solid var(--rojo)', margin: compacto ? undefined : '16px 0' }}>
        <h3>No se pudo mostrar {nombre}</h3>
        <div className="meta" style={{ margin: '6px 0 12px' }}>
          Lo que ya cargaste está guardado. Tocá Reintentar; si vuelve a pasar, recargá la app y avisá a sistemas.
        </div>
        <div className="row-actions">
          <button className="btn btn-primary" onClick={() => this.setState({ error: null })}>Reintentar</button>
          <button className="btn" onClick={() => window.location.reload()}>Recargar la app</button>
        </div>
      </div>
    )
  }
}
