import type { ReactNode } from 'react'

/**
 * v2.87 — Explicación a pedido. Antes estos textos estaban siempre a la vista y
 * tapaban lo importante. Nada se borró: quedan a un toque en el "?".
 * Los avisos que piden una acción NO van acá: esos se muestran siempre.
 */
export default function Ayuda({ children, texto = '¿Cómo funciona?' }: { children: ReactNode; texto?: string }) {
  return (
    <details className="ayuda no-print">
      <summary><span className="ayuda-ico" aria-hidden="true">?</span>{texto}</summary>
      <div className="meta">{children}</div>
    </details>
  )
}
