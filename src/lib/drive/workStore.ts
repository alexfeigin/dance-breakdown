import { clear, createStore, del, get, keys, set } from 'idb-keyval'
import type { VideoChoice } from './driveCopy'
import type { Destination } from './driveFolders'
import type { Claim } from './driveOnce'
import { openKv } from '../kv'
import { drivePrefix, workDatabase, workFilesDatabase } from '../storageKeys'
import type { DriveReference } from '../breakdown/types'
import { UserFacingError } from '../userFacingError'

/*
 * What this browser remembers about work with Drive, so that a lost answer, a closed tab or an expired connection
 * leaves nothing twice and nothing forgotten. There is one record for each thing that is worked on.
 */

interface Common {
  /** The permission ID. No other account ever goes on with it. */
  account: string
  /** What it is about. A second try for the same thing goes on with this record. */
  of: string
  /**
   * The app goes on with it by itself. Otherwise it was stopped, and the user knows. The record then only
   * makes sure that a new try finds what the last one created.
   */
  going: boolean
  /** When it was last asked for. */
  at: number
  /** Drive didn't answer. How often in a row, and when any tab may try again. */
  later?: { tries: number; at: number }
  /** Where its video file is kept. New for each file that the user chose, so that an earlier one is never taken for it. */
  kept?: string
}
/** A Local Breakdown on its way to Drive. */
export interface SaveWork extends Common {
  kind: 'save'
  title: string
  destination: Destination
  /** The file that the user had open, to notice another one. None if the Breakdown has no local Video. */
  file?: { name: string; size: number; lastModified: number }
  /** Its Video in Drive, once it is there. */
  video?: DriveReference & { hash: string }
  document?: Claim
  /** Its title when the document was last sent, which named the file. */
  sentTitle?: string
}
/** A copy of a Drive Breakdown. It holds none of the content, which can be someone else's. */
export interface CopyWork extends Common {
  kind: 'copy'
  source: DriveReference
  choice: VideoChoice
  /** The Video of the source, with the key that opened it. */
  linked?: DriveReference
  /** Checksum of the source and the choice, as the user saw them. */
  agreed: string
  /** The same for what the claims are for. */
  revision?: string
  /** New Breakdown and Segment IDs, by those in the source. */
  ids: Record<string, string>
  video?: Claim
  document?: Claim
}
/** A video file for a Drive Breakdown. */
export interface VideoWork extends Common {
  kind: 'video'
  document: DriveReference
  title: string
  fileName: string
  /** The Video that it replaces. */
  previous?: string
}
/** A move that also has to keep, or take back, people's access. */
export interface MoveWork extends Common {
  kind: 'move'
  name: string
}
export type Work = SaveWork | CopyWork | VideoWork | MoveWork

const month = 30 * 24 * 60 * 60_000
const workPrefix = 'work:'
const claimPrefix = 'claim:'
export const workKey = ({ account, kind, of }: Pick<Work, 'account' | 'kind' | 'of'>) => workPrefix + JSON.stringify([account, kind, of])

const transact = openKv(workDatabase, 'work')
/** Only without IndexedDB. Nothing can be left from before then, and what is kept here lasts as long as the page. */
const memory = typeof indexedDB === 'undefined' ? new Map<string, unknown>() : undefined
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))

/** What was sent before isn't known, or can't be kept. Sending anything now could make a second file. */
export class RecordUnavailable extends UserFacingError {
  constructor(cause: unknown) {
    super('This browser can’t store what it needs to do this safely, so nothing more was sent. Check its storage space, then try again.', { cause })
  }
}
const use = <T>(change: (values: Map<string, unknown>) => T): Promise<T> =>
  transact(change).then(({ result }) => result, cause => {
    if (memory) return change(memory)
    throw new RecordUnavailable(cause)
  })

const write = (key: string, value?: unknown) => use(values => { if (value === undefined) values.delete(key); else values.set(key, value) })
async function readAll() {
  const all = await use(values => {
    for (const [key, value] of values) if (((value as { at?: number }).at ?? 0) < Date.now() - month) values.delete(key)
    return new Map(values)
  })
  for (const [key, value] of all) if (isStopped(key, value as Work)) all.set(key, { ...value as Work, going: false })
  return all
}

/* A stop has to last even if the database refuses it, or another tab would go on. It is noted beside it then. */
const stoppedKey = (key: string) => drivePrefix + 'stopped:' + key
function isStopped(key: string, { at }: Work) {
  try { return Number(localStorage.getItem(stoppedKey(key)) ?? 0) >= at } catch { return false }
}
function forgetStop(work: Work) {
  try { localStorage.removeItem(stoppedKey(workKey(work))) } catch { /* none can be there */ }
}
/** Whether the browser took note that the app doesn't go on with it. What it created stays known, for the user's next try. */
export async function stopWork(work: Work) {
  await dropFile(work)
  try {
    await write(workKey(work), plain({ ...work, going: false }))
    return true
  } catch {
    try {
      localStorage.setItem(stoppedKey(workKey(work)), String(work.at))
      return true
    } catch { return false }
  }
}

export async function loadWork<K extends Work['kind']>(which: { account: string; kind: K; of: string }) {
  return (await readAll()).get(workKey(which)) as Extract<Work, { kind: K }> | undefined
}
export async function keepWork(work: Work) {
  await write(workKey(work), plain(work))
  if (work.going) forgetStop(work)
}
/** It is done, or there is nothing left to go on with. */
export async function endWork(work: Work) {
  try {
    await write(workKey(work))
    forgetStop(work)
  } catch {
    // Still there, but nothing goes on with it.
    await stopWork(work)
  }
  await dropFile(work)
}
/** What the app still has to go on with for this account. Also removes files that nothing needs any more, but only if it could read what is needed. */
export async function unfinishedWork(account: string): Promise<Work[]> {
  // Before the records, because a file is stored after its record.
  const files = await storedFiles()
  const works = [...await readAll()].filter(([key]) => key.startsWith(workPrefix)).map(([, value]) => value as Work).filter(({ going }) => going)
  const needed = new Set(works.map(({ kept }) => kept))
  for (const key of files) if (!needed.has(key)) void del(key, store()).catch(() => {})
  return works.filter(work => work.account === account)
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
    load: async () => (await readAll()).get(key) as C | undefined,
    keep: (claim: C | undefined) => write(key, claim && { ...plain(claim), at: Date.now() }),
  }
}
export const videoClaim = (account: string, folder: string, hash: string) => claimAt<VideoClaim>('video', account, folder, hash)
/** A folder that was asked for, until Drive confirms it. */
export const folderClaim = (account: string, parent: string, name: string) => claimAt<Claim>('folder', account, parent, name)

/** Reset removes everything about work with Drive. What is in Drive stays there. */
export async function clearWork() {
  memory?.clear()
  await transact(values => values.clear())
  await clear(store())
}
