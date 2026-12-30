import { useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { useAuth } from '../auth/AuthContext'
import { esResponsableLogistica, esSuperAdmin } from '../auth/roles'
import { guardarControlCalidad } from '../sync/syncEngine'
import type { DespachoTrafo } from '../types'
import { fechaCorta, hhmm } from '../lib/time'
import ChecklistCalidad, { type ResultadoChecklist } from './ChecklistCalidad'
import { constructivoDe } from './formularios'
import { ETAPA_FINAL_LABEL, formularioFinal, idControlFinal, type ControlCalidad } from './controles'

// ============================================================
// v2.80 — CONTROL FINAL · PRODUCTO TERMINADO (en la ficha de Despacho).
//
// La hoja 2 de las planillas de Montaje tiene dos columnas. La del Encargado de
// Montaje se completa en Calidad; esta, la de Producto Terminado, la completa
// Despacho antes de liberar el trafo. Cada columna es su propia fila (ver
// calidad/controles.ts), así nadie le pisa la suya al otro.
// ============================================================

/** Quién completa Producto Terminado: los encargados de Despacho y el super admin. */
function puedeCompletarPT(usuario?: string, superAdmin = false): boolean {
  return superAdmin || usuario === 'melany' || esResponsableLogistica(usuario)
}

export default function ControlFinalDespacho({ despacho: d }: { despacho: DespachoTrafo }) {
  const { usuario } = useAuth()
  const ref = d.laboratorioId ?? d.id
  const montaje = useLiveQuery(() => db.controlesCalidad.get(idControlFinal('montaje', ref)), [ref])
  const pt = useLiveQuery(() => db.controlesCalidad.get(idControlFinal('pt', ref)), [ref])
  const [abierto, setAbierto] = useState<'hacer' | 'ver_pt' | 'ver_montaje' | null>(null)
  const puede = puedeCompletarPT(usuario?.usuario, esSuperAdmin(usuario))
  const linea = d.linea === 'rural' ? 'rural' : 'distribucion'

  async function guardar(r: ResultadoChecklist) {
    const ahora = new Date().toISOString()
    const c: ControlCalidad = {
      id: idControlFinal('pt', ref), formulario: r.formulario.id, rit: r.formulario.rit, version: r.formulario.version,
      etapa: 'pt', laboratorioId: d.laboratorioId, despachoId: d.id, linea,
      modelo: d.modelo, nroSerie: d.nroSerie || undefined, ot: d.ot || undefined,
      respuestas: r.respuestas, datos: r.datos, resultado: r.resultado, itemsNo: r.noItems.length,
      completadoPor: usuario?.usuario, completadoEn: ahora, actualizado: ahora,
    }
    await guardarControlCalidad(c)
    setAbierto(null)
  }

  const estado = (c: ControlCalidad | undefined) => c
    ? <span style={{ color: c.resultado === 'ok' ? 'var(--estado-fin)' : 'var(--rojo)', fontWeight: 700 }}>
        {c.resultado === 'ok' ? '✓ OK' : `✗ ${c.itemsNo} en No`} · {c.completadoPor} {c.completadoEn ? `${fechaCorta(c.completadoEn)} ${hhmm(c.completadoEn)}` : ''}
      </span>
    : <span style={{ color: 'var(--naranja)', fontWeight: 700 }}>pendiente</span>

  const encabezado = <div className="meta"><strong>{d.modelo ?? '—'}</strong>{d.nroSerie ? ` · Serie ${d.nroSerie}` : ''} · {d.cliente || 'Stock'}{d.ot ? ` · OF ${d.ot}` : ''}</div>

  return (
    <div className="card" style={{ borderLeft: `4px solid ${pt ? 'var(--estado-fin)' : 'var(--naranja)'}` }}>
      <div className="meta">{ETAPA_FINAL_LABEL.montaje}: {estado(montaje)}</div>
      <div className="meta" style={{ marginTop: 4 }}>{ETAPA_FINAL_LABEL.pt}: {estado(pt)}</div>
      <div className="row-actions" style={{ marginTop: 8 }}>
        {montaje && <button className="btn" onClick={() => setAbierto('ver_montaje')}>Ver control de montaje</button>}
        {pt
          ? <button className="btn" onClick={() => setAbierto('ver_pt')}>Ver Producto Terminado</button>
          : puede && <button className="btn btn-primary" style={{ flex: 1, fontWeight: 800 }} onClick={() => setAbierto('hacer')}>Hacer control (Producto Terminado)</button>}
      </div>

      {abierto === 'hacer' && (
        <ChecklistCalidad
          formularioId={formularioFinal(linea)}
          constructivo={constructivoDe(d.modelo, d.tipo)}
          encabezado={encabezado}
          quien={`${ETAPA_FINAL_LABEL.pt}: ${usuario?.nombre ?? ''}`}
          textoGuardar="Guardar control"
          onGuardar={guardar}
          onCancelar={() => setAbierto(null)}
        />
      )}
      {(abierto === 'ver_pt' || abierto === 'ver_montaje') && (() => {
        const c = abierto === 'ver_pt' ? pt : montaje
        if (!c) return null
        return (
          <ChecklistCalidad
            formularioId={c.formulario}
            soloLectura
            inicial={{ respuestas: c.respuestas, datos: c.datos }}
            encabezado={encabezado}
            quien={`${c.etapa ? ETAPA_FINAL_LABEL[c.etapa] : ''}: ${c.completadoPor ?? '—'}`}
            textoGuardar=""
            onCancelar={() => setAbierto(null)}
          />
        )
      })()}
    </div>
  )
}
