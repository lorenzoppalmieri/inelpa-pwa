import { useMemo } from 'react'
import { useLiveQuery } from 'dexie-react-hooks'
import { db } from '../db/dexie'
import { rosterLogistica, type RosterLogistica } from './personal'

/** Equipo de logística vigente (se actualiza solo cuando Lorenzo lo cambia). */
export function useRosterLogistica(): RosterLogistica {
  const personal = useLiveQuery(() => db.personalLogistica.toArray(), [])
  return useMemo(() => rosterLogistica(personal ?? []), [personal])
}
