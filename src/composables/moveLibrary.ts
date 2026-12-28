import type { Move } from '../lib/breakdown/types'
import { newId } from '../lib/ids'
import { state } from './localState'

/** The Move Library, for a screen that offers its moves. */
export const moves = () => state.library

/** Add a move to it. Returns the one that has this name already, if there is one. */
export function addMove(name: string): Move | null {
  const trimmed = name.trim()
  if (!trimmed) return null
  const existing = state.library.find(e => e.name.trim().toLowerCase() === trimmed.toLowerCase())
  if (existing) return existing
  const entry = { id: newId(), name: trimmed }
  state.library.push(entry)
  return entry
}
