import { clear, createStore, del, get, keys, set } from 'idb-keyval'
import type { Claim } from './driveOnce'
import { next, type Work, type WorkEvent, type WorkId } from './workState'
import { openKv } from '../kv'
import type { VideoChoice } from './driveCopy'
import { currentVersion, examine, isObject, type Schema } from '../migration/examine'
import { claim as claimSchema, work as workSchema } from '../migration/schemas'
import { drivePrefix, workDatabase, workFilesDatabase } from '../storageKeys'
import { UserFacingError } from '../userFacingError'
import { clone } from '../clone'

/*
 * What this browser remembers about work with Drive, so that a lost answer, a closed tab or an expired connection
 * leaves nothing twice and nothing forgotten. Which states there are is in `workState.ts`.
 *
 * Every change reads and writes the record in one transaction, so nothing is ever replaced that wasn't read. If that
 * fails, `RecordUnavailable` says that nothing is known or was changed. Whoever gets it sends nothing and waits. The same
 * goes for a record that is damaged or from a later version of the app (ADR 0004), and that one is never replaced or removed.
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
type Check = (value: unknown) => boolean
const text: Check = value => typeof value === 'string'
const time: Check = value => Number.isFinite(value)
const listOf = (check: Check): Check => value => Array.isArray(value) && value.every(check)
/** Without some of this, the app could send something a second time, or somewhere else. A field ending in `?` can be missing. */
const shape = (fields: Record<string, Check>): Check => value => isObject(value) && Object.entries(fields)
  .every(([name, check]) => name.endsWith('?') ? value[name.slice(0, -1)] === undefined || check(value[name.slice(0, -1)]) : check(value[name]))
const reference = { id: text, 'resourceKey?': text }
const claimed = { id: text, hashes: listOf(text) }
const choices: Record<VideoChoice, true> = { reuse: true, copy: true, download: true, none: true }
const kinds: Record<Work['kind'], Check> = {
  save: shape({
    title: text, 'sentTitle?': text, 'document?': shape(claimed), 'video?': shape({ ...reference, hash: text }),
    destination: shape({ path: listOf(text), found: listOf(shape(reference)), missing: listOf(text) }),
    'file?': shape({ name: text, size: time, lastModified: time }),
  }),
  copy: shape({
    source: shape(reference), 'linked?': shape(reference), choice: value => text(value) && Object.hasOwn(choices, value as string),
    agreed: text, 'revision?': text, ids: value => isObject(value) && Object.values(value).every(text), made: time,
    'video?': shape(claimed), 'document?': shape(claimed),
  }),
  video: shape({ document: shape(reference), title: text, fileName: text, 'previous?': text }),
  move: shape({ name: text, move: text }),
}
const common = shape({
  kind: value => text(value) && Object.hasOwn(kinds, value as string), account: text, of: text, going: value => typeof value === 'boolean', at: time,
  'later?': shape({ tries: time, at: time }), 'kept?': text,
})
const validWork = (key: string) => (value: unknown): value is Work =>
  common(value) && kinds[(value as Work).kind](value) && workKey(value as Work) === key
type StoredClaim = Claim & { at: number }
const validClaim = (value: unknown): value is StoredClaim => shape({ ...reference, ...claimed, at: time })(value)

const examineAt = (key: string, value: unknown) => key.startsWith(workPrefix) ? examine(workSchema, value, validWork(key))
  : key.startsWith(claimPrefix) ? examine(claimSchema, value, validClaim) : { state: 'unrecognized' as const }
/** What is stored there, without its version. Throws if there is something that can't be read. */
function read<T extends Work | StoredClaim>(values: Map<string, unknown>, key: string): T | undefined {
  if (!values.has(key)) return undefined
  const examined = examineAt(key, values.get(key))
  if (!('value' in examined)) throw new Error('Stored work is ' + examined.state)
  const { version: _, ...content } = examined.value as (Work | StoredClaim) & { version: number }
  return content as T
}
const write = (values: Map<string, unknown>, key: string, schema: Schema, content: Work | StoredClaim) =>
  values.set(key, { ...clone(content), version: currentVersion(schema) })
/** Returns the record as it is afterwards. */
const apply = (key: string, event: WorkEvent) => use(values => {
  const before = read<Work>(values, key)
  const after = next(before, event)
  if (after === before) return before
  if (after) write(values, key, workSchema, after)
  else values.delete(key)
  return after && clone(after)
})
const isOld = ({ at }: { at: number }) => at < Date.now() - month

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

/** The latest try that ended, or that ended like this. Throws if the browser can't tell. */
function noted(key: string, end?: End) {
  const here = unstored.get(key)
  const known = here && (!end || here.end === end) ? here.at : 0
  const ends: End[] = end ? [end] : ['stopped', 'finished']
  return Math.max(known, ...hasNotes() ? ends.map(end => Number(localStorage.getItem(noteKey(key, end)) ?? 0)) : [])
}
const note = (key: string, end: End, at: number) => localStorage.setItem(noteKey(key, end), String(at))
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
  let [ended, finished] = [0, 0]
  // The user's own wish needs no permission from these. If they can't be read, what was created is only looked for again.
  try { [ended, finished] = [noted(key), noted(key, 'finished')] } catch { /* unknown */ }
  const { begun, earlier } = await use(values => {
    const earlier = read<Work>(values, key)
    const usable = earlier && earlier.at > finished && !isOld(earlier) ? earlier : undefined
    const begun = clone(next(usable, { type: 'begin', work, after: Math.max(ended, earlier?.at ?? 0) })!)
    write(values, key, workSchema, begun)
    return { begun, earlier }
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

/**
 * As stored, or as a note says. Rejects if that can't be told, because it may have been stopped. Whoever loads it can go on
 * with it or end it, so it is in the current format from then on: a tab with an earlier build knows only some of the notes.
 */
export async function loadWork<W extends WorkId>(which: W) {
  const key = workKey(which)
  const stored = await use(values => {
    const work = read<Work>(values, key)
    upgradeAt(values, key)
    return work
  })
  return stored && !isOld(stored) ? asNoted(key, stored) as Extract<Work, { kind: W['kind'] }> : undefined
}
/** Only work that goes on needs the notes, so storage that can't be read stops nothing else. */
function asNoted(key: string, work: Work): Work {
  try {
    return work.going && noted(key) >= work.at ? { ...work, going: false } : work
  } catch (cause) {
    throw new RecordUnavailable(cause)
  }
}

/**
 * What the app still has to go on with for this account. One record that can't be read doesn't stop the others. Also
 * brings what earlier versions stored to the current format, and removes what nothing needs any more, but only if it could read what is needed.
 */
export async function unfinishedWork(account: string): Promise<Work[]> {
  // Before the records, because a file is stored after its record.
  const files = await storedFiles()
  const all = await use(values => new Map(values))
  const examined = [...all].map(([key, value]) => ({ key, ...examineAt(key, value) }))
  const readable = examined.flatMap(item => 'value' in item ? [item] : [])
  const going = readable.flatMap(({ key, value }) => 'kind' in value && !isOld(value) ? [asNoted(key, value)] : []).filter(({ going }) => going)
  const needed = new Set(going.map(({ kept }) => kept))
  // A stop that isn't stored can still be undone by closing this tab, and what can't be read may need its file.
  if (!unstored.size && readable.length === examined.length) for (const key of files) if (!needed.has(key)) void del(key, store()).catch(() => {})
  if (readable.some(({ state, value }) => state === 'older' || isOld(value))) void use(tidy).catch(() => {})
  return going.filter(work => work.account === account)
}

function tidy(values: Map<string, unknown>) {
  for (const [key, stored] of values) {
    const examined = examineAt(key, stored)
    if (!('value' in examined)) continue
    if (isOld(examined.value)) values.delete(key)
    else upgradeAt(values, key)
  }
}
function upgradeAt(values: Map<string, unknown>, key: string) {
  const examined = examineAt(key, values.get(key))
  if (examined.state === 'older') values.set(key, examined.value)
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
      const claim = read<StoredClaim>(values, key)
      return claim && !isOld(claim) ? claim as unknown as C : undefined
    }),
    keep: (claim: C | undefined) => use(values => {
      // One that can't be read stays.
      read(values, key)
      if (claim) write(values, key, claimSchema, { ...claim, at: Date.now() })
      else values.delete(key)
    }),
    /** Other work can need the same file and have a newer claim by now. That one stays. */
    forget: ({ id }: Claim) => use(values => {
      if (read<StoredClaim>(values, key)?.id === id) values.delete(key)
    }),
  }
}
export const videoClaim = (account: string, folder: string, hash: string) => claimAt<VideoClaim>('video', account, folder, hash)
/** A folder that was asked for, until Drive confirms it. */
export const folderClaim = (account: string, parent: string, name: string) => claimAt<Claim>('folder', account, parent, name)

/** Reset removes everything about work with Drive, except what can't be read, with its note and any file it can need. What is in Drive stays there. */
export async function clearWork() {
  memory?.clear()
  unstored.clear()
  const { result: left } = await transact(values => {
    for (const [key, stored] of values) if ('value' in examineAt(key, stored)) values.delete(key)
    return [...values.keys()]
  })
  if (!left.length) await clear(store())
  if (!hasNotes()) return
  const kept = new Set(left.flatMap(key => [noteKey(key, 'stopped'), noteKey(key, 'finished')]))
  Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!)
    .filter(key => key.startsWith(noteKey('', 'stopped')) || key.startsWith(noteKey('', 'finished'))).filter(key => !kept.has(key)).forEach(key => localStorage.removeItem(key))
}
