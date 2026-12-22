import { useMemo, useState } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../../db/dexie'
import { esCausaLogistica } from '../../types'
import AlertaMaterial from './AlertaMaterial'
import AlertaParadas from './AlertaParadas'
import AlertaRetrabajos, { useRetrabajosPendientes } from './AlertaRetrabajos'

// ============================================================
// v2.87 — LOS TRES AVISOS EN UNA LÍNEA.
// Antes eran tres carteles apilados arriba del Gantt. Ahora se ve cuántos hay
// de cada uno y se abre el que interesa. Los carteles son los mismos de siempre
// (material tiene destinatario propio, por eso no se mezclan las listas).
// ============================================================
type Cual = 'material' | 'paradas' | 'lab'

export default function AlertasResumen({ conRetrabajos, onIrRetrabajos }: { conRetrabajos: boolean; onIrRetrabajos: () => void }) {
  const pausadas = useLiveQuery(() => db.tareas.where('estado').equals('pausada').toArray(), []) ?? []
  const lab = useRetrabajosPendientes()
  const [abierto, setAbierto] = useState<Cual | null>(null)

  const { material, otras } = useMemo(() => {
    let material = 0, otras = 0
    for (const t of pausadas) {
      const p = t.paradas.find((x) => !x.fin)
      if (!p) continue
      if (esCausaLogistica(p.causa)) material++; else otras++
    }
    return { material, otras }
  }, [pausadas])

  const chips = ([
    { id: 'material', n: material, txt: material === 1 ? 'espera material' : 'esperan material', tono: 'rojo' },
    { id: 'paradas', n: otras, txt: otras === 1 ? 'parada por otra causa' : 'paradas por otras causas', tono: 'naranja' },
    { id: 'lab', n: conRetrabajos ? lab.length : 0, txt: lab.length === 1 ? 'rechazado en Laboratorio' : 'rechazados en Laboratorio', tono: 'rojo' },
  ] as { id: Cual; n: number; txt: string; tono: string }[]).filter((c) => c.n > 0)

  if (chips.length === 0) return null
  const activo = chips.some((c) => c.id === abierto) ? abierto : null
  return (
    <div className="no-print">
      <div className="avisos">
        {chips.map((c) => (
          <button key={c.id} type="button" className={`aviso-chip ${c.tono}` + (activo === c.id ? ' on' : '')}
            aria-expanded={activo === c.id} onClick={() => setAbierto((a) => (a === c.id ? null : c.id))}>
            <strong>{c.n}</strong> {c.txt} <span aria-hidden="true">{activo === c.id ? '▴' : '▾'}</span>
          </button>
        ))}
      </div>
      {activo === 'material' && <AlertaMaterial compacto />}
      {activo === 'paradas' && <AlertaParadas compacto desplegado />}
      {activo === 'lab' && <AlertaRetrabajos onIr={onIrRetrabajos} />}
    </div>
  )
}
