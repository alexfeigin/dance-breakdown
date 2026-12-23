import { clear, createStore, del, entries, set } from 'idb-keyval'
import { driveCacheDatabase } from './storageKeys'
import type { DriveFile } from './drive'
import type { Breakdown, DriveReference } from './types'

/**
 * What a Drive view needs to look unchanged after a reload: the last root
 * listing, the Breakdowns shared with the account and confirmed document previews, per account (ADR 0002). It is a
 * display cache only. Drive still checks access before anything is opened.
 */
export interface CachedListing {
  account: { permissionId: string; emailAddress?: string; displayName?: string }
  root: DriveFile
  videos: DriveFile
  breakdowns: DriveFile
  files: DriveFile[]
  /** The folder last shown in the library, so a reload returns to it. */
  path?: DriveFile[]
}
export interface CachedDocument { file: DriveFile; plan: Breakdown }
/** A visited folder: its checked path from the library root and its children. */
export interface CachedFolder { path: DriveFile[]; files: DriveFile[] }

let store: ReturnType<typeof createStore> | undefined
const db = () => store ??= createStore(driveCacheDatabase, 'views')
const listingKey = (account: string) => account + '/listing'
const documentPrefix = (account: string) => account + '/document/'
const sharedKey = (account: string) => account + '/shared-files'
// Before #17 each opened shared document had its own entry, with only its ID and key.
// Drive's list can leave such a file out, so an entry stays until Drive has answered about it.
const oldSharedPrefix = (account: string) => account + '/shared/'
const folderPrefix = (account: string) => account + '/folder/'

// Writes and wipes run in order, so a Disconnect cannot be undone by a write
// that was already queued. Each write re-checks that its grant is still live.
let queue = Promise.resolve()
function enqueue(task: () => Promise<unknown>) {
  queue = queue.then(task).then(() => {}, () => {})
  return queue
}

export async function loadDriveView(account: string) {
  await queue
  try {
    const all = await entries<string, unknown>(db())
    const documents: CachedDocument[] = []
    let shared: DriveFile[] = []
    const openedBefore: DriveReference[] = []
    const folders: CachedFolder[] = []
    let listing: CachedListing | undefined
    for (const [key, value] of all) {
      if (key === listingKey(account)) listing = value as CachedListing
      else if (key.startsWith(documentPrefix(account))) documents.push(value as CachedDocument)
      else if (key === sharedKey(account)) shared = value as DriveFile[]
      else if (key.startsWith(oldSharedPrefix(account))) openedBefore.push(value as DriveReference)
      else if (key.startsWith(folderPrefix(account))) folders.push(value as CachedFolder)
    }
    return { listing, documents, folders, shared, openedBefore }
  } catch {
    return { documents: [], folders: [], shared: [], openedBefore: [] }
  }
}

/** Writes for one account, ignored once `live` turns false (grant ended). */
export function driveViewWriter(account: string, live: () => boolean) {
  const write = (task: () => Promise<unknown>) => enqueue(() => live() ? task() : Promise.resolve())
  // Plans can arrive as reactive proxies, which IndexedDB cannot clone. They are plain JSON.
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))
  return {
    /** `settled` is a file whose entry from before #17 this list replaces. */
    shared: (value: readonly DriveFile[], settled?: string) => write(async () => {
      await set(sharedKey(account), plain(value), db())
      if (settled) await del(oldSharedPrefix(account) + settled, db())
    }),
    listing: (value: CachedListing) => write(() => set(listingKey(account), plain(value), db())),
    document: (value: CachedDocument) => write(() => set(documentPrefix(account) + value.file.id, plain(value), db())),
    drop: (id: string) => write(() => del(documentPrefix(account) + id, db())),
    folder: (value: CachedFolder) => write(() => set(folderPrefix(account) + value.path.at(-1)!.id, plain(value), db())),
  }
}

/** Disconnect: forget every account's listing and previews. */
export function wipeDriveViews() {
  return enqueue(() => clear(db()))
}
