import type { Breakdown, Move } from '../breakdown/types'
import { isObject, type Fields } from './examine'

/*
 * The formats from before each kind of data said its version, as releases on `drive-key-setup` and `master` wrote them.
 * This list is closed: every later format has a version and a step in `schemas.ts`. What isn't known here is passed on
 * as it is or refused, never guessed, so that the owner's check decides and the stored data stays. Examples of real
 * files and Pending Saves are in `__tests__/oldFormats.ts`.
 */

/** Before 20 December 2026 a Breakdown had no song, tempo or URL. */
export type OldBreakdown = Omit<Breakdown, 'song' | 'bpm' | 'slug'> & Partial<Pick<Breakdown, 'song' | 'bpm' | 'slug'>>
/** Before 20 December 2026 a move had notes. */
export type OldMove = Move & { notes?: string }

// The old lists are compared by digests of what these two return. Another result would bring back what was deleted.
export const completeBreakdown = (value: OldBreakdown): Breakdown => ({ ...value, song: value.song ?? '', bpm: value.bpm ?? null, slug: value.slug ?? null })
export const completeMove = ({ id, name }: OldMove): Move => ({ id, name })

const each = <T, R>(list: unknown, complete: (value: T) => R) =>
  Array.isArray(list) ? list.map(item => isObject(item) ? complete(item as T) : item) : list
/** The two lists that versions before ADR 0003 read and write. They never get a version, because only those versions write them. */
export const oldLists = (breakdowns: unknown, library: unknown) => ({ breakdowns: each(breakdowns, completeBreakdown), library: each(library, completeMove) })
/** The Breakdowns and moves of a file or a Pending Save. */
const completeLists = (value: Fields) => ({
  ...value, plans: each(value.plans, completeBreakdown), ...value.library !== undefined && { library: each(value.library, completeMove) },
})

/**
 * Exports, backups and Drive documents. All of them say `schemaVersion: 1`, whatever fields their Breakdowns have. From
 * before there was an app, there are bare lists of Segments.
 */
export function oldFile(input: unknown) {
  if (Array.isArray(input)) {
    if (!input.length || !input.every(item => isObject(item) && typeof item.title === 'string')) return undefined
    return { app: 'wcs-sequence-planner', kind: 'plan', plans: [{ title: 'Imported Breakdown', patterns: input }] }
  }
  return isObject(input) && input.app === 'wcs-sequence-planner' && input.schemaVersion === 1 ? completeLists(input) : undefined
}
/**
 * What versions before #128 wrote to Drive for the same content, byte for byte once it is JSON. Its checksum tells a
 * document that was only upgraded from one that somebody edited.
 */
export const asOldFile = <T extends object>(content: T) => ({ ...content, schemaVersion: 1 })

/** Until 22 December 2026 all tabs shared one, with everything in it and no `changes`. Then each tab had its own, at first without folders. */
export function oldPendingSave(input: unknown) {
  if (!isObject(input)) return undefined
  const { folders = [], changes, kept } = input
  if (changes === undefined) return { ...completeLists(input), folders }
  return {
    ...input, folders,
    changes: isObject(changes) ? { ...changes, folders: changes.folders ?? [] } : changes,
    kept: isObject(kept) ? { ...kept, folders: kept.folders ?? {} } : kept,
  }
}

/** Of what was sent without an answer, drafts had only the last checksum, `sentHash`, at first. `sentHashes` came with #121, if there are several. */
export function oldDraft(input: unknown) {
  if (!isObject(input)) return undefined
  const { sentHash, sentHashes, ...draft } = input
  // An older tab could have gone on with it since. Then only `sentHash` is right.
  const sent: unknown[] = Array.isArray(sentHashes) && sentHashes.at(-1) === sentHash ? sentHashes : [sentHash]
  return { ...draft, sent: sent.filter(hash => typeof hash === 'string') }
}

/** Before #121 the date in a copy was when it was last asked for. */
export function oldWork(input: unknown) {
  return isObject(input) && input.kind === 'copy' && input.made === undefined ? { ...input, made: input.at } : input
}
