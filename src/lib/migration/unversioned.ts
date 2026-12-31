import type { Breakdown, Move } from '../breakdown/types'
import { isObject } from './examine'

/*
 * Exports and backups from before `schemaVersion: 2`, as releases on `drive-key-setup` and `master` wrote them. This list
 * is closed: every later format has a version and a step in `schemas.ts`. What isn't known here is passed on as it is or
 * refused, never guessed. Real examples are in `__tests__/oldFormats.ts`.
 */

/** Before 20 December 2026 a Breakdown had no song, tempo or URL. */
type OldBreakdown = Omit<Breakdown, 'song' | 'bpm' | 'slug'> & Partial<Pick<Breakdown, 'song' | 'bpm' | 'slug'>>
/** Before 20 December 2026 a move had notes. */
type OldMove = Move & { notes?: string }

const completeBreakdown = (value: OldBreakdown): Breakdown => ({ ...value, song: value.song ?? '', bpm: value.bpm ?? null, slug: value.slug ?? null })
const completeMove = ({ id, name }: OldMove): Move => ({ id, name })

const each = <T, R>(list: unknown, complete: (value: T) => R) =>
  Array.isArray(list) ? list.map(item => isObject(item) ? complete(item as T) : item) : list

/**
 * All of them say `schemaVersion: 1`, whatever fields their Breakdowns have. From before there was an app, there are bare
 * lists of Segments.
 */
export function oldFile(input: unknown) {
  if (Array.isArray(input)) {
    if (!input.length || !input.every(item => isObject(item) && typeof item.title === 'string')) return undefined
    return { app: 'wcs-sequence-planner', kind: 'plan', plans: [{ title: 'Imported Breakdown', patterns: input }] }
  }
  if (!isObject(input) || input.app !== 'wcs-sequence-planner' || input.schemaVersion !== 1) return undefined
  return { ...input, plans: each(input.plans, completeBreakdown), ...input.library !== undefined && { library: each(input.library, completeMove) } }
}
