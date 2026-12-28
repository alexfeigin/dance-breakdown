import { toRaw } from 'vue'
import { duplicateContent, hasInput, makeBreakdown } from '../lib/breakdown/seed'
import { DEFAULT_TITLE } from '../lib/breakdown/slug'
import type { ImportResult } from '../lib/breakdown/transfer'
import type { Breakdown } from '../lib/breakdown/types'
import { ensureFolder } from './localFolders'
import { state } from './localState'
import { freeSlug, nameSlug } from './localUrls'
import { addMove } from './moveLibrary'

export function createBreakdown(fields: Parameters<typeof makeBreakdown>[0] = {}): Breakdown {
  const breakdown = makeBreakdown({ title: DEFAULT_TITLE, ...fields })
  state.breakdowns.unshift(breakdown)
  begun.add(breakdown)
  return state.breakdowns[0]
}
/** Those that this page created. After a reload they are ordinary ones. */
const begun = new WeakSet<Breakdown>()
export const begunHere = (breakdown: Breakdown) => begun.has(toRaw(breakdown))
/** Nothing of the user's is in it. A URL counts, because only a title or the user gives it one. */
export const isEmpty = (breakdown: Breakdown) => !hasInput(breakdown) && !breakdown.slug
/** There is nothing to bring back, so it doesn't go to the trash. */
export function dropEmpty(breakdown: Breakdown) {
  if (isEmpty(breakdown) && state.breakdowns.includes(breakdown)) state.breakdowns.splice(state.breakdowns.indexOf(breakdown), 1)
}

export function duplicateBreakdown(breakdown: Breakdown): Breakdown {
  const copy = duplicateContent(breakdown, breakdown.folder)
  state.breakdowns.splice(state.breakdowns.indexOf(breakdown) + 1, 0, copy)
  nameSlug(copy)
  return copy
}

/** Add what a file holds. */
/* ---------- import ---------- */

export function applyImport(result: ImportResult): { breakdowns: number; library: number } {
  state.breakdowns.unshift(...result.breakdowns)
  // Keep an imported URL if it is free, otherwise number it; unnamed ones get one from the title.
  result.breakdowns.forEach(breakdown => {
    if (breakdown.slug) breakdown.slug = freeSlug(breakdown.slug, breakdown)
    else nameSlug(breakdown)
  })
  result.breakdowns.forEach(({ id, folder }) => {
    if (folder) state.breakdowns.find(item => item.id === id)!.folder = ensureFolder(folder)
  })
  result.folders.forEach(ensureFolder)
  const before = state.library.length
  result.library.forEach(e => addMove(e.name))
  return { breakdowns: result.breakdowns.length, library: state.library.length - before }
}
