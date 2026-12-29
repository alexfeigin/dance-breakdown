import { clear, createStore, del, entries, promisifyRequest, set } from 'idb-keyval'
import { driveCacheDatabase } from '../storageKeys'
import type { DriveFile } from './drive'
import type { Breakdown, DriveReference } from '../breakdown/types'
import { clone } from '../clone'
import { currentVersion, examine, isObject, upgraded } from '../migration/examine'
import { file as documentSchema, sharedEntry } from '../migration/schemas'
import { type DriveDocument, rememberedDocument, validBreakdown } from './driveDocuments'

/**
 * What a Drive view needs to look unchanged after a reload: the last root
 * listing, the Breakdowns shared with the account and confirmed document previews, per account (ADR 0002). It is a
 * display cache: Drive still checks access before anything is opened. Video cleanup also relies on
 * the shared entries, to count Breakdowns that Drive's list leaves out.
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
/** As it is stored: `plan` is the old name for a Breakdown. */
type StoredDocument = Pick<DriveDocument, 'file' | 'older'> & { plan: Breakdown }
/** It stands in for the document as long as the checksum is the same, so it is checked like that. */
function validPreview(value: unknown): value is StoredDocument {
  if (!isObject(value)) return false
  const { file, plan: breakdown } = value
  return isObject(file) && typeof file.id === 'string' && validBreakdown(breakdown)
}
/** A visited folder: its checked path from the library root and its children. */
export interface CachedFolder { path: DriveFile[]; files: DriveFile[] }
/** A shared document opened or listed here. Before #17 only its ID and key were stored. */
export type CachedShared = DriveReference & Partial<DriveFile> & { storedAt?: number }
/** A Breakdown in Recent. Drive has the list itself. This copy shows before Drive answers, or without a connection. */
export type CachedRecent = DriveFile & { storedAt?: number }

const viewedAt = (file: DriveFile) => Date.parse(file.viewedByMeTime ?? '') || 0
export const newestFirst = (files: Iterable<DriveFile>) => [...files].sort((a, b) => viewedAt(b) - viewedAt(a))

let store: ReturnType<typeof createStore> | undefined
const db = () => store ??= createStore(driveCacheDatabase, 'views')
const listingKey = (account: string) => account + '/listing'
/** Previews of another version of documents have another key. An earlier version of the app would take them for its own, and save over the document (ADR 0004). */
const documentPrefix = (account: string) => account + '/document-' + currentVersion(documentSchema) + '/'
const isOutdated = (key: string, account: string) => key.startsWith(account + '/document/')
// One entry per file, so a tab never erases what another remembered: Drive's list can leave
// a file out, and this is then the only record that it uses a Video. Entries from before #17
// hold only the ID and key.
const sharedPrefix = (account: string) => account + '/shared/'
// One entry per file here too, so tabs don't erase what another just opened.
const recentPrefix = (account: string) => account + '/recent/'
const recentRange = (account: string) => IDBKeyRange.bound(recentPrefix(account), recentPrefix(account) + '\uffff')
const folderPrefix = (account: string) => account + '/folder/'

const validShared = (value: unknown): value is CachedShared & { version: number } => isObject(value) && typeof value.id === 'string'
/** One entry without its version, or undefined if it can't be read. */
function sharedAt(stored: unknown): CachedShared | undefined {
  const examined = examine(sharedEntry, stored, validShared)
  if (!('value' in examined)) return
  const { version: _, ...file } = examined.value
  return file
}

/** Reads and replaces one entry in one transaction, so no tab can write in between. Undefined removes it. */
const change = (key: string, next: (stored: unknown) => unknown) => db()('readwrite', views => {
  const request = views.get(key)
  request.onsuccess = () => {
    const after = next(request.result)
    if (after === undefined) views.delete(key)
    else if (after !== request.result) views.put(after, key)
  }
  return promisifyRequest(views.transaction)
})

// Writes and wipes run in order, so a Disconnect cannot be undone by a write
// that was already queued. Each write re-checks that its grant is still live.
let queue = Promise.resolve()
function enqueue(task: () => Promise<unknown>) {
  queue = queue.then(task).then(() => {}, () => {})
  return queue
}

/** The shared documents every tab has remembered by now. Rejects when they can't be read, which isn't the same as none. */
export async function readShared(account: string) {
  await queue
  return (await entries<string, unknown>(db()))
    .filter(([key]) => key.startsWith(sharedPrefix(account))).map(([, value]) => {
      const shared = sharedAt(value)
      if (!shared) throw new Error('A remembered shared Breakdown can’t be read')
      return shared
    })
}

/** The Recent items every tab has remembered by now. None when they can't be read: Drive has the list itself. */
export async function readRecent(account: string) {
  await queue
  try {
    return await db()('readonly', views => promisifyRequest<CachedRecent[]>(views.getAll(recentRange(account))))
  } catch {
    return []
  }
}

export async function loadDriveView(account: string) {
  await queue
  try {
    const all = await entries<string, unknown>(db())
    const documents: DriveDocument[] = []
    const shared: CachedShared[] = []
    const folders: CachedFolder[] = []
    const recent: CachedRecent[] = []
    let listing: CachedListing | undefined
    for (const [key, value] of all) {
      if (key === listingKey(account)) listing = value as CachedListing
      else if (key.startsWith(documentPrefix(account))) {
        if (!validPreview(value)) continue
        const { file, plan: breakdown, older } = value
        const document = await rememberedDocument({ file, breakdown, older })
        if (document) documents.push(document)
      } else if (isOutdated(key, account)) void enqueue(() => del(key, db()))
      else if (key.startsWith(sharedPrefix(account))) {
        const file = sharedAt(value)
        if (file) shared.push(file)
        if (examine(sharedEntry, value, validShared).state === 'older') void enqueue(() => change(key, stored => upgraded(sharedEntry, stored, validShared) ?? stored))
      } else if (key.startsWith(recentPrefix(account))) recent.push(value as CachedRecent)
      else if (key.startsWith(folderPrefix(account))) folders.push(value as CachedFolder)
    }
    return { listing, documents, folders, shared, recent }
  } catch {
    return { documents: [], folders: [], shared: [], recent: [] }
  }
}

/** Writes for one account, ignored once `live` turns false (grant ended). */
export function driveViewWriter(account: string, live: () => boolean) {
  const write = (task: () => Promise<unknown>) => enqueue(() => live() ? task() : Promise.resolve())
  /** Removes an entry, unless a tab stored it again at or after `since`. */
  const dropBefore = (key: string, since: number, readable: (stored: unknown) => boolean = () => true) => write(() => change(key, stored =>
    readable(stored) && ((stored as { storedAt?: number } | undefined)?.storedAt ?? -Infinity) < since ? undefined : stored))
  const readableShared = (stored: unknown) => stored === undefined || !!sharedAt(stored)
  // Breakdowns can arrive as reactive proxies, which IndexedDB cannot clone. They are plain JSON.
  return {
    // One that can't be read stays as it is.
    shared: (value: DriveFile) => write(() => change(sharedPrefix(account) + value.id, stored =>
      readableShared(stored) ? { ...clone(value), storedAt: Date.now(), version: currentVersion(sharedEntry) } : stored)),
    dropShared: (id: string, since: number) => dropBefore(sharedPrefix(account) + id, since, readableShared),
    /**
     * Remembers these, then keeps the `limit` newest of everything stored. One transaction, so what another tab
     * viewed counts by its own time: an older answer never replaces it, and a tab that missed it never evicts it.
     */
    recent: (files: readonly DriveFile[], limit: number) => write(() => db()('readwrite', views => {
      const request = views.getAll(recentRange(account))
      request.onsuccess = () => {
        const all = new Map((request.result as CachedRecent[]).map(file => [file.id, file]))
        for (const file of files) {
          const stored = all.get(file.id)
          const { viewedByMeTime } = newestFirst(stored ? [file, stored] : [file])[0]
          all.set(file.id, { ...clone(file), viewedByMeTime, storedAt: Date.now() })
        }
        const changed = new Set(files.map(file => file.id))
        newestFirst(all.values()).forEach((file, i) => {
          if (i >= limit) views.delete(recentPrefix(account) + file.id)
          else if (changed.has(file.id)) views.put(file, recentPrefix(account) + file.id)
        })
      }
      return promisifyRequest(views.transaction)
    })),
    dropRecent: (id: string, since: number) => dropBefore(recentPrefix(account) + id, since),
    listing: (value: CachedListing) => write(() => set(listingKey(account), clone(value), db())),
    document: ({ file, breakdown, older }: DriveDocument) =>
      write(() => set(documentPrefix(account) + file.id, clone<StoredDocument>({ file, plan: breakdown, older }), db())),
    drop: (id: string) => write(() => del(documentPrefix(account) + id, db())),
    folder: (value: CachedFolder) => write(() => set(folderPrefix(account) + value.path.at(-1)!.id, clone(value), db())),
  }
}

/** Disconnect: forget every account's listing and previews. */
export function wipeDriveViews() {
  return enqueue(() => clear(db()))
}
