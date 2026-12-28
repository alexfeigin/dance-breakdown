import { clear, createStore, del, get, keys, set } from 'idb-keyval'
import type { VideoChoice } from './driveCopy'
import type { Destination } from './driveFolders'
import type { Claim } from './driveOnce'
import { openKv } from './kv'
import { workDatabase, workFilesDatabase } from './storageKeys'
import type { DriveReference } from './types'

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
}
/** A Local Breakdown on its way to Drive. */
export interface SaveWork extends Common {
  kind: 'save'
  title: string
  destination: Destination
  /** The file that the user had open, to notice another one. */
  file?: { name: string; size: number; lastModified: number }
  /** Its Video in Drive, once it is there. */
  video?: DriveReference & { fileName: string }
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
/** What the browser refused to store. It then lasts as long as the page. */
const unstored = new Map<string, unknown>()
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))

async function write(key: string, value?: unknown) {
  try {
    await transact(values => { if (value === undefined) values.delete(key); else values.set(key, value) })
    unstored.delete(key)
  } catch {
    if (value === undefined) unstored.delete(key)
    else unstored.set(key, value)
  }
}
async function readAll() {
  const stored = await transact(values => {
    for (const [key, value] of values) if (((value as { at?: number }).at ?? 0) < Date.now() - month) values.delete(key)
    return new Map(values)
  }).then(({ result }) => result, () => new Map<string, unknown>())
  return new Map([...stored, ...unstored])
}

export async function loadWork<K extends Work['kind']>(which: { account: string; kind: K; of: string }) {
  return (await readAll()).get(workKey(which)) as Extract<Work, { kind: K }> | undefined
}
export const keepWork = (work: Work) => write(workKey(work), plain(work))
/** It is done, or there is nothing left to go on with. */
export async function endWork(work: Work) {
  await write(workKey(work))
  await dropFile(work)
}
/** What the app still has to go on with for this account. Also removes files that nothing needs any more. */
export async function unfinishedWork(account: string): Promise<Work[]> {
  // Before the records, because a file is stored after its record.
  const files = await storedFiles()
  const works = [...await readAll()].filter(([key]) => key.startsWith(workPrefix)).map(([, value]) => value as Work).filter(({ going }) => going)
  const needed = new Set(works.map(workKey))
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
export const keepFile = async (work: Work, file: File) => {
  try { await set(workKey(work), file, store()) } catch { /* no room */ }
}
export async function fileOf(work: Work): Promise<File | undefined> {
  try { return await get(workKey(work), store()) } catch { return undefined }
}
export async function dropFile(work: Work) {
  try { await del(workKey(work), store()) } catch { /* nothing stored */ }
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
  unstored.clear()
  await transact(values => values.clear())
  await clear(store())
}
