import { useEffect, useState, type ReactNode } from 'react'

// ============================================================
// v2.88 — "¿LA PIEZA ESTÁ BIEN?" (sectores sin planilla de calidad).
//
// Antes era un confirm() del navegador: Aceptar = OK y Cancelar = DEFECTO. El
// que tocaba Cancelar para volver atrás finalizaba la pieza como defectuosa y
// abría un caso en SGO. Ahora son tres botones con nombre y volver no hace nada.
// Los botones se habilitan a los 0,6 s: mismo criterio contra el doble toque
// que ConfirmarAccion.
// ============================================================
export default function PreguntaCalidad({ detalle, onOk, onDefecto, onVolver }: {
  detalle?: ReactNode
  onOk: () => void
  onDefecto: (texto: string) => void
  onVolver: () => void
}) {
  const [armado, setArmado] = useState(false)
  const [conDefecto, setConDefecto] = useState(false)
  const [texto, setTexto] = useState('')
  useEffect(() => {
    setArmado(false)
    const id = setTimeout(() => setArmado(true), 600)
    return () => clearTimeout(id)
  }, [conDefecto])

  return (
    <div className="modal-overlay">
      <div className="modal confirmar-accion" role="alertdialog" aria-modal="true">
        <h2 className="confirmar-titulo">{conDefecto ? '¿Qué defecto tiene?' : 'Control de calidad: ¿la pieza está bien?'}</h2>
        {detalle && <div className="confirmar-detalle">{detalle}</div>}
        {conDefecto ? (
          <>
            <textarea className="input" rows={3} autoFocus value={texto} onChange={(e) => setTexto(e.target.value)}
              placeholder="Describí el defecto o el motivo del rechazo" style={{ width: '100%', marginBottom: 12 }} />
            <div className="confirmar-botones">
              <button className="btn confirmar-btn" onClick={() => setConDefecto(false)}>Volver</button>
              <button className="btn confirmar-btn btn-rojo" disabled={!armado || !texto.trim()} onClick={() => onDefecto(texto.trim())}>Finalizar con defecto</button>
            </div>
          </>
        ) : (
          <>
            <div className="confirmar-botones" style={{ marginBottom: 12 }}>
              <button className="btn confirmar-btn btn-rojo" disabled={!armado} onClick={() => setConDefecto(true)}>✗ Tiene un defecto</button>
              <button className="btn confirmar-btn btn-verde" disabled={!armado} onClick={onOk}>✓ Está bien</button>
            </div>
            <button className="btn btn-bloque" onClick={onVolver}>Volver sin finalizar</button>
          </>
        )}
      </div>
    </div>
  )
}
