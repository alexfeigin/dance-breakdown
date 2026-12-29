import { continues } from './draftStanding'
import { DamagedDocument, examineDocument } from './driveDocuments'
import type { Claim } from './driveOnce'
import { tabIsOpen, thisTab } from './editLease'
import { exportBreakdown } from '../breakdown/transfer'
import { newId } from '../ids'
import { currentVersion, examine, isObject } from '../migration/examine'
import { draft } from '../migration/schemas'
import { drivePrefix } from '../storageKeys'
import type { Breakdown, DriveReference } from '../breakdown/types'
import { UserFacingError } from '../userFacingError'

/** A Breakdown that is written here before Drive has a file for it. */
export interface NewDocument extends Claim {
  /** The folder it goes to, from Breakdowns down. */
  path: Array<DriveReference & { name: string }>
  /** Shared folders the user agreed to. */
  agreed: string[]
  /** The Video it began with. */
  video?: string
}

function validNew(create: Partial<NewDocument> | undefined): create is NewDocument {
  return typeof create?.id === 'string' && [create.path, create.agreed, create.hashes].every(Array.isArray)
    && !!create.path!.length && create.path!.every(folder => typeof folder?.id === 'string' && typeof folder.name === 'string')
}

/** What a draft adds to the document in it. The rest of it is checked where it is used. */
interface Added { baseHash?: unknown; sent: string[]; create?: Partial<NewDocument>; by?: unknown }
const validAdded = (value: unknown): value is Added => isObject(value) && Array.isArray(value.sent)

/** Both the draft and the document in it have a version. Throws if either can't be read, and then the entry stays as it is. */
function readEntry(text: string) {
  const { breakdown, older } = examineDocument(text)
  const examined = examine(draft, JSON.parse(text), validAdded)
  // Without what it is based on, the next edit would replace it as if it were based on nothing.
  if (!('value' in examined)) throw new DamagedDocument()
  return { breakdown, added: examined.value, older: older || examined.state === 'older' }
}
const entryText = (breakdown: Breakdown, { baseHash, sent, create, by }: Added) =>
  JSON.stringify({ ...exportBreakdown(breakdown), draftVersion: currentVersion(draft), baseHash, sent, create, by })
/** The same draft in the current format, still by the tab that wrote it. */
function upgradedEntry(text: string) {
  const { breakdown, added, older } = readEntry(text)
  return older ? entryText(breakdown, added) : text
}

const sharedKey = (account: string, id: string) => drivePrefix + 'draft:' + JSON.stringify([account, id])

function keys(account: string, id: string) {
  const shared = sharedKey(account, id)
  return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
    .filter(key => key === shared || key.startsWith(shared + ':')).sort()
}

/*
 * Drafts that this tab wrote or took over. It goes on with those by itself. Any other one was left behind by an
 * earlier visit, so the user is asked. A reload keeps the list. A tab that is opened again by the browser after it was
 * closed can have it too, so only a reload reads it.
 */
const writtenKey = drivePrefix + 'written'
function loadWritten() {
  try {
    const [page] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    return new Set<string>(page?.type === 'reload' ? JSON.parse(sessionStorage.getItem(writtenKey) ?? '[]') : [])
  } catch {
    return new Set<string>()
  }
}
let written: Set<string> | undefined
export const writtenHere = (account: string, id: string) => (written ??= loadWritten()).has(sharedKey(account, id))
export function noteWritten(account: string, id: string | undefined, is: boolean) {
  if (!id || writtenHere(account, id) === is) return
  if (is) written!.add(sharedKey(account, id))
  else written!.delete(sharedKey(account, id))
  // Without storage, a reload asks.
  try { sessionStorage.setItem(writtenKey, JSON.stringify([...written!])) } catch { /* not remembered */ }
}

/** Whether edits are waiting in this browser, from any tab. Storage that can't be read may hold some. */
export function hasDraft(account: string, id: string) {
  try {
    return keys(account, id).length > 0
  } catch {
    return true
  }
}

/** The files of this account whose edits are waiting in this browser. */
export function draftedFiles(account: string) {
  const prefix = drivePrefix + 'draft:'
  try {
    return new Set(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
      .filter(key => key.startsWith(prefix + JSON.stringify([account]).slice(0, -1) + ','))
      .map(key => JSON.parse(key.slice(prefix.length, key.indexOf(']', prefix.length) + 1))[1] as string))
  } catch {
    return new Set<string>()
  }
}

/** Breakdowns of this account that are only in this browser, because they were never saved to Drive. */
export function newDrafts(account: string) {
  const found = new Map<string, { title: string; doc: NewDocument }>()
  try {
    const prefix = drivePrefix + 'draft:' + JSON.stringify([account]).slice(0, -1) + ','
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!
      if (!key.startsWith(prefix)) continue
      try {
        const { breakdown, create } = openEntry(key)
        if (breakdown && create) found.set(create.id, { title: breakdown.title, doc: create })
      } catch { /* Damaged. Opening the Breakdown reports it. */ }
    }
  } catch { /* Storage can't be read. */ }
  return [...found.values()]
}

/** Keep a version in an entry of its own, for the next tab that takes drafts. */
export function storeDraft(account: string, id: string, breakdown: Breakdown, baseHash?: string) {
  openEntry(sharedKey(account, id) + ':' + newId()).replace(breakdown, baseHash)
}

export class DraftStorageFull extends UserFacingError {
  constructor(cause: unknown) {
    super('Unsaved edits are waiting in this browser, but its storage is full. Free some space, then reopen this Breakdown.', { cause })
  }
}

export type DriveDraft = ReturnType<typeof openEntry>

/** One entry for every tab, for browsers in which several tabs can edit. */
export const driveDraft = (account: string, id: string) => openEntry(sharedKey(account, id))

/** Whatever draft there is, without taking it over. */
export const peekDraft = (account: string, id: string) => openEntry(keys(account, id)[0] ?? sharedKey(account, id))

/** The entries with a draft. First the one that continues what Drive has, whose checksums are `current`, and then the newest. */
function waiting(account: string, id: string, current: readonly string[] = []) {
  const goesOn = ({ baseHash: base, sent }: DriveDraft) => continues({ base, sent }, current)
  return keys(account, id).map(key => ({ key, entry: openEntry(key) })).filter(({ entry }) => entry.breakdown)
    .sort((a, b) => Number(goesOn(b.entry)) - Number(goesOn(a.entry)) || b.entry.breakdown!.updatedAt - a.entry.breakdown!.updatedAt)
}
/** The edits that opening the Breakdown would bring up. Throws if they can't be read. */
export const readDraft = (account: string, id: string, current?: readonly string[]) => waiting(account, id, current)[0]?.entry.breakdown

/** Whether the tab that last worked on those edits is still open. If it handed them over, there is nothing to ask. */
export async function writerIsOpen(account: string, id: string, current?: readonly string[]) {
  try {
    const by = waiting(account, id, current)[0]?.entry.by
    return !!by && await tabIsOpen(by)
  } catch {
    return false
  }
}

/**
 * The stored draft, moved to an entry that only this owner writes. A tab that lost
 * its lease while frozen can therefore never overwrite or delete its successor's
 * draft. What it still had to store stays in an entry of its own.
 */
export function takeDraft(account: string, id: string, owner: string, current?: readonly string[]) {
  const shared = sharedKey(account, id)
  const own = () => shared + ':' + newId()
  const key = shared + ':' + owner
  const from = waiting(account, id, current)[0]?.key
  if (from && from !== key) {
    try {
      localStorage.setItem(key, upgradedEntry(localStorage.getItem(from)!))
    } catch (cause) {
      // Continuing in the old entry could overwrite what its owner still stores there.
      throw new DraftStorageFull(cause)
    }
    localStorage.removeItem(from)
  }
  return openEntry(key, own)
}

// Synchronous so closing the tab during the debounce needs no final async write.
// Only replace or retire the exact entry this editor last read or wrote.
function openEntry(key: string, elsewhere?: () => string) {
  let previous = localStorage.getItem(key)
  const stored = previous === null ? undefined : readEntry(previous)
  const breakdown = stored?.breakdown
  /** The Breakdown this entry last held, also after another tab took it over. */
  let last = breakdown && JSON.stringify(breakdown)

  const { baseHash, sent, create, by }: Added = stored?.added ?? { sent: [] }

  function current() {
    return localStorage.getItem(key) === previous
  }

  const entry = {
    breakdown, current,
    /** The tab that wrote it. Drafts from before #100 don't say. */
    by: typeof by === 'string' ? by : undefined,
    baseHash: typeof baseHash === 'string' ? baseHash : undefined,
    /** Checksums of what was sent without an answer, oldest first. */
    sent,
    /** Set until Drive has the file. Stored with the next `replace`. */
    create: validNew(create) ? create : undefined as NewDocument | undefined,
    replace(next?: Breakdown, baseHash?: string, sent: readonly string[] = []) {
      const mine = current()
      const content = next && JSON.stringify(next)
      if (!mine) {
        if (!elsewhere) return false
        // Another tab took the draft over. It is theirs now, and edits made since start a new one.
        if (content === undefined || content === last) return true
      }
      const old = mine && previous !== null ? key : undefined
      if (next) {
        const text = entryText(next, { baseHash, sent: [...sent], create: entry.create, by: thisTab() })
        // A new key for every version. A tab that is just taking this draft over removes
        // only the version it read, never one stored a moment later.
        const to = elsewhere?.() ?? key
        localStorage.setItem(to, text)
        if (old !== undefined && old !== to) localStorage.removeItem(old)
        key = to
        previous = text
        last = content
      } else {
        if (old !== undefined) localStorage.removeItem(old)
        previous = null
      }
      return true
    },
  }
  return entry
}
