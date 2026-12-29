import { clear, createStore, del, get, keys, set } from 'idb-keyval'
import type { Claim } from './driveOnce'
import { next, type Work, type WorkEvent, type WorkId } from './workState'
import { openKv } from '../kv'
import { oldWork } from '../migration/unversioned'
import { drivePrefix, workDatabase, workFilesDatabase } from '../storageKeys'
import { UserFacingError } from '../userFacingError'
import { clone } from '../clone'

/*
 * What this browser remembers about work with Drive, so that a lost answer, a closed tab or an expired connection
 * leaves nothing twice and nothing forgotten. Which states there are is in `workState.ts`.
 *
 * Every change reads and writes the record in one transaction, so nothing is ever replaced that wasn't read. If that
 * fails, `RecordUnavailable` says that nothing is known or was changed. Whoever gets it sends nothing and waits.
 */

const month = 30 * 24 * 60 * 60_000
const workPrefix = 'work:'
const claimPrefix = 'claim:'
/** Where its record is. */
export const workKey = ({ account, kind, of, move }: WorkId) => workPrefix + JSON.stringify([account, kind, of, ...move ? [move] : []])

const transact = openKv(workDatabase, 'work')
/** Only without IndexedDB. Nothing can be left from before then, and what is kept here lasts as long as the page. */
const memory = typeof indexedDB === 'undefined' ? new Map<string, unknown>() : undefined

/** What was sent before isn't known, or can't be kept. Sending anything now could make a second file. */
export class RecordUnavailable extends UserFacingError {
  constructor(cause: unknown) {
    super('This browser can’t store what it needs to do this safely, so nothing more was sent. Check its storage space, then try again.', { cause })
  }
}
/** Another try, or a reset, took over. This one must not send or store anything more. */
export class Superseded extends Error {}

const use = <T>(change: (values: Map<string, unknown>) => T): Promise<T> =>
  transact(change).then(({ result }) => result, cause => {
    if (memory) return change(memory)
    throw new RecordUnavailable(cause)
  })
/** A record, also one that an older version stored. */
const read = (values: Map<string, unknown>, key: string) => oldWork(values.get(key)) as Work | undefined
/** Returns the record as it is afterwards. */
const apply = (key: string, event: WorkEvent) => use(values => {
  const before = read(values, key)
  const after = next(before, event)
  if (after === before) return before
  if (after) values.set(key, clone(after))
  else values.delete(key)
  return after && clone(after)
})
const isOld = (value: unknown) => ((value as { at?: number }).at ?? 0) < Date.now() - month

/* ---------- a stop that the database refuses ---------- */
/*
 * A stop or an end has to last anyway, or the work would go on. Then a note beside the database says so, with the `at`
 * of the try that it is about. The record catches up when the database works again.
 */
type End = 'stopped' | 'finished'
const noteKey = (key: string, end: End) => drivePrefix + end + ':' + key
/** Ends that nothing could store. This tab knows them, and keeps other tabs away until they are stored: see `driveWork.ts`. */
const unstored = new Map<string, { at: number; end: End }>()
const hasNotes = () => typeof localStorage !== 'undefined'

/** Throws if the browser can't tell. */
function noted(key: string, end: End) {
  const here = unstored.get(key)
  const known = here && (end === 'stopped' || here.end === end) ? here.at : 0
  return Math.max(known, hasNotes() ? Number(localStorage.getItem(noteKey(key, end)) ?? 0) : 0)
}
function note(key: string, end: End, at: number) {
  // Tabs with an earlier version only know this one.
  localStorage.setItem(noteKey(key, 'stopped'), String(at))
  if (end === 'finished') localStorage.setItem(noteKey(key, 'finished'), String(at))
}
function forgetNotes(key: string, at: number) {
  if ((unstored.get(key)?.at ?? Infinity) <= at) unstored.delete(key)
  try {
    for (const end of ['stopped', 'finished'] as const) {
      if (Number(localStorage.getItem(noteKey(key, end)) ?? Infinity) <= at) localStorage.removeItem(noteKey(key, end))
    }
  } catch { /* It is about an earlier try than the next one, so it does no harm. */ }
}

/** Resolves to whether that is stored in this browser. Otherwise only this tab knows, and `storeEnd` tries again. */
async function conclude(work: Work, end: End) {
  const key = workKey(work)
  const { at } = work
  try {
    await apply(key, { type: end === 'stopped' ? 'stop' : 'finish', at })
    forgetNotes(key, at)
    return true
  } catch {
    try {
      note(key, end, at)
      if (unstored.get(key)?.at === at) unstored.delete(key)
      return true
    } catch {
      unstored.set(key, { at, end })
      return false
    }
  }
}
/** Whether only this tab knows that this work ended, whichever try of it. */
export const isUnstored = (work: Work) => unstored.has(workKey(work))
/** Tries again to store that. */
export async function storeEnd(work: Work) {
  const left = unstored.get(workKey(work))
  if (left) await conclude({ ...work, at: left.at }, left.end)
}

/* ---------- the records ---------- */

/** The user asks for it. `work` then also has what the try before it created. Resolves to that one, if there was one. */
export async function beginWork(work: Work): Promise<Work | undefined> {
  const key = workKey(work)
  let [stopped, finished] = [0, 0]
  // The user's own wish needs no permission from these. If they can't be read, what was created is only looked for again.
  try { [stopped, finished] = [noted(key, 'stopped'), noted(key, 'finished')] } catch { /* unknown */ }
  const { begun, earlier } = await use(values => {
    const earlier = read(values, key)
    const usable = earlier && earlier.at > finished && !isOld(earlier) ? earlier : undefined
    const begun = clone(next(usable, { type: 'begin', work, after: Math.max(stopped, finished, earlier?.at ?? 0) })!)
    values.set(key, begun)
    return { begun: clone(begun), earlier }
  })
  forgetNotes(key, begun.at - 1)
  become(work, begun)
  return earlier
}
/** The app goes on with it. `work` becomes what is stored. False if there is nothing to go on with any more. */
export async function resumeWork(work: Work) {
  const stored = await loadWork(work)
  if (!stored?.going) return false
  become(work, stored)
  return true
}
/** Nothing of what was known before may be left. */
function become(work: Work, stored: Work) {
  for (const key of Object.keys(work)) delete work[key as keyof Work]
  Object.assign(work, stored)
}
/** Stores what this try knows. Rejects if it isn't the current one any more. */
export async function keepWork(work: Work) {
  if ((await apply(workKey(work), { type: 'progress', work }))?.at !== work.at) throw new Superseded()
}
/** Drive didn't answer. No tab tries again before `until`, so that they don't take turns without a pause. */
export async function postponeWork(work: Work, until: (tries: number) => number) {
  await apply(workKey(work), { type: 'wait', at: work.at, until: until(work.later?.tries ?? 0) })
}
/** The app doesn't go on with it. What it created stays known, for the user's next try. Resolves to whether this browser took note. */
export async function stopWork(work: Work) {
  const stored = await conclude(work, 'stopped')
  // Without that note it could begin again, and then it would need the file.
  if (stored) await dropFile(work)
  return stored
}
/** It is done, or there is nothing left to go on with. */
export async function endWork(work: Work) {
  const stored = await conclude(work, 'finished')
  await dropFile(work)
  return stored
}

/** As stored, or as a note says. Rejects if that can't be told, because it may have been stopped. */
export async function loadWork<W extends WorkId>(which: W) {
  const key = workKey(which)
  const stored = await use(values => read(values, key))
  return stored && !isOld(stored) ? asNoted(key, stored) as Extract<Work, { kind: W['kind'] }> : undefined
}
/** Only work that goes on needs the notes, so storage that can't be read stops nothing else. */
function asNoted(key: string, work: Work): Work {
  try {
    return work.going && noted(key, 'stopped') >= work.at ? { ...work, going: false } : work
  } catch (cause) {
    throw new RecordUnavailable(cause)
  }
}

/** What the app still has to go on with for this account. Also removes what nothing needs any more, but only if it could read what is needed. */
export async function unfinishedWork(account: string): Promise<Work[]> {
  // Before the records, because a file is stored after its record.
  const files = await storedFiles()
  const all = await use(values => new Map(values))
  const going = [...all].filter(([key, value]) => key.startsWith(workPrefix) && !isOld(value))
    .map(([key, value]) => asNoted(key, oldWork(value) as Work)).filter(({ going }) => going)
  const needed = new Set(going.map(({ kept }) => kept))
  // A stop that isn't stored can still be undone by closing this tab.
  if (!unstored.size) for (const key of files) if (!needed.has(key)) void del(key, store()).catch(() => {})
  if ([...all.values()].some(isOld)) {
    void use(values => { for (const [key, value] of values) if (isOld(value)) values.delete(key) }).catch(() => {})
  }
  return going.filter(work => work.account === account)
}

/* ---------- the video file, for as long as it isn't in Drive ---------- */
let files: ReturnType<typeof createStore> | undefined
// Not at the top: without IndexedDB this throws.
const store = () => files ??= createStore(workFilesDatabase, 'files')

async function storedFiles() {
  try { return await keys<string>(store()) } catch { return [] }
}
/** Resolves when the file is stored, or can't be. Without it, a closed tab ends the upload. */
export const keepFile = async ({ kept }: Work, file: File) => {
  if (!kept) return
  try {
    // The records come first. They are what keeps anything from being made twice.
    const { quota, usage = 0 } = await navigator.storage?.estimate?.() ?? {}
    if (quota && quota - usage < 2 * file.size) return
    await set(kept, file, store())
  } catch { /* no room */ }
}
/** Rejects if that can't be read right now, which doesn't mean that there is none. */
export async function fileOf({ kept }: Work): Promise<File | undefined> {
  try {
    return kept ? await get(kept, store()) : undefined
  } catch (cause) {
    throw new RecordUnavailable(cause)
  }
}
export async function dropFile({ kept }: Work) {
  try { if (kept) await del(kept, store()) } catch { /* nothing stored */ }
}

/* ---------- Videos sent to Drive, by content: whatever needs the same Video goes on with the same upload ---------- */
export interface VideoClaim extends Claim {
  /** It arrived. Drive's listings can miss it for a moment. */
  done?: boolean
}
function claimAt<C extends Claim>(...what: string[]) {
  const key = claimPrefix + JSON.stringify(what)
  return {
    key,
    load: () => use(values => {
      const claim = values.get(key)
      return claim && !isOld(claim) ? claim as C : undefined
    }),
    keep: (claim: C | undefined) => use(values => {
      if (claim) values.set(key, { ...clone(claim), at: Date.now() })
      else values.delete(key)
    }),
    /** Other work can need the same file and have a newer claim by now. That one stays. */
    forget: ({ id }: Claim) => use(values => {
      if ((values.get(key) as C | undefined)?.id === id) values.delete(key)
    }),
  }
}
export const videoClaim = (account: string, folder: string, hash: string) => claimAt<VideoClaim>('video', account, folder, hash)
/** A folder that was asked for, until Drive confirms it. */
export const folderClaim = (account: string, parent: string, name: string) => claimAt<Claim>('folder', account, parent, name)

/** Reset removes everything about work with Drive. What is in Drive stays there. */
export async function clearWork() {
  memory?.clear()
  unstored.clear()
  await transact(values => values.clear())
  await clear(store())
  if (!hasNotes()) return
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
    .filter(key => key.startsWith(noteKey('', 'stopped')) || key.startsWith(noteKey('', 'finished'))).forEach(key => localStorage.removeItem(key))
}
