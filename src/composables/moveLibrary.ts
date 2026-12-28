import type { Move } from '../lib/breakdown/types'
import { newId } from '../lib/ids'
import { state } from './localState'

/** Add a move to the Move Library. Returns the one that has this name already, if there is one. */
/* ---------- library ---------- */

export function addMove(name: string): Move | null {
  const trimmed = name.trim()
  if (!trimmed) return null
  const existing = state.library.find(e => e.name.trim().toLowerCase() === trimmed.toLowerCase())
  if (existing) return existing
  const entry = { id: newId(), name: trimmed }
  state.library.push(entry)
  return entry
}
