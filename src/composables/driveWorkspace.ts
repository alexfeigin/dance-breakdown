import { ref, type Ref, type ShallowRef } from 'vue'
import type { DriveReference } from '../lib/breakdown/types'
import { type ConnectedWorkspace, type discoverWorkspace, type DriveFile, everyPage, folderType } from '../lib/drive/drive'
import type { DriveDocument } from '../lib/drive/driveDocuments'
import { cannotOpen, FileUnavailable } from '../lib/drive/driveErrors'
import { isDocument } from '../lib/drive/driveLibrary'
import { listingChanges } from '../lib/drive/driveListings'
import { type CachedFolder, type CachedRecent, type CachedShared, type driveViewWriter, readShared } from '../lib/drive/driveViewCache'
import type { pickFiles, pickFolder } from '../lib/drive/googlePicker'
import { untilAny } from '../lib/signals'
import { createDocumentCache } from './documentCache'
import { driveRecent } from './driveRecent'
import { driveShared } from './driveShared'

/**
 * A connected grant and the library state it holds. The methods below are the
 * only writers of that state: `shared`, `known`, `recent`, `path` and the root `files`.
 */
export type Workspace = ConnectedWorkspace & {
  /**
   * Lasts for as long as this tab belongs to the account, also while it has no connection. `signal` ends with the grant.
   * What names the account's files, or tells what became of them, may be on screen until this ends.
   */
  readonly accountSignal: AbortSignal
  documents: ReturnType<typeof createDocumentCache>
  /** Google Picker: the files selected, or none when it is cancelled. */
  pick(signal: AbortSignal, linkedIds?: readonly string[]): ReturnType<typeof pickFiles>
  /** Google Picker for a folder directly inside `parent`, or nothing when it is cancelled. */
  pickFolder(signal: AbortSignal, parent: string): ReturnType<typeof pickFolder>
  /** Breakdowns shared with this account, as last listed by Drive or opened here. */
  readonly shared: Readonly<ShallowRef<readonly DriveFile[]>>
  /** Brings `shared` up to date with Drive. Rejects, changing nothing, when Drive's list can't be read in full. */
  refreshShared(attempt: AbortSignal): Promise<void>
  readonly known: ReadonlyMap<string, DriveReference>
  /** `known`, with the shared Breakdowns every tab has remembered by now. Rejects when those can't be read. */
  references(): Promise<ReadonlyMap<string, DriveReference>>
  /** Breakdowns this account viewed last, newest first: from Drive's record, with those opened here that its list doesn't have yet. */
  readonly recent: Readonly<ShallowRef<readonly DriveFile[]>>
  /**
   * Brings `recent` up to date with Drive. Rejects when anything could not be checked: a list that can't be
   * read changes nothing, and an item that can't be checked stays while the other answers apply.
   */
  refreshRecent(attempt: AbortSignal): Promise<void>
  readonly path: readonly DriveFile[]
  /**
   * Shows a folder listing. A confirmed listing is also remembered; a remembered
   * one shown before its refresh is not. Only Breakdowns listings change which
   * documents the cache refreshes.
   */
  browsed(path: DriveFile[], items: DriveFile[], confirmed?: boolean): void
  /** Remembers a checked listing without showing it, as in the Video chooser. */
  listed(path: DriveFile[], items: DriveFile[]): void
  /**
   * Call before asking Drive for a listing, and pass the answer through the result. It takes out what
   * was moved or trashed here in between, which a late answer still contains, and puts in what was added.
   */
  asking(): (folder: DriveFile, files: DriveFile[]) => DriveFile[]
  /** Set while Drive can't be asked yet for a folder that was just restored, or for one inside it. */
  returning(path: readonly DriveFile[]): Promise<void> | undefined
  /** The remembered children of this exact path, if it was visited. */
  remembered(path: readonly DriveFile[]): DriveFile[] | undefined
  /** A document selected outside the library, such as in Google Picker. */
  selected(file: DriveFile): void
  /** A document read successfully from Drive. */
  opened(file: DriveFile): void
  /** The user deliberately opened this document. Tells Drive, without waiting: a failure never affects the open document. */
  viewed(file: DriveFile): void
  /** Opening failed. If Drive's answer was about the file, it leaves `recent`. */
  openFailed(id: string, cause: unknown): void
  /**
   * A new document, or a folder on the way to it, in the last folder of `path`. Without a path that is
   * Breakdowns. A folder that already has a tile keeps its place.
   */
  added(file: DriveFile, path?: readonly DriveFile[]): void
  /** An item that left the folder it was listed in for another one. */
  moved(item: DriveFile, from: DriveFile, to: readonly DriveFile[]): void
  /** A document whose file has a new name. */
  renamed(file: DriveFile): void
  /** An item moved to Drive's trash. `inside` is everything that went with a folder. */
  removed(id: string, inside?: readonly DriveFile[]): void
  /** An item that came back from Drive's trash. */
  restored(file: DriveFile): void
  /** An item in the trash that was deleted forever. */
  purged(id: string): void
  /** What is in Drive's trash and can be restored or deleted by this account, most recently deleted first. */
  trash(attempt: AbortSignal): Promise<DriveFile[]>
  /** Folders and root listing confirmed by discovery after a remembered view was shown. */
  discovered(result: Pick<ConnectedWorkspace, 'root' | 'videos' | 'breakdowns' | 'files'>): void
  /** Changes when the root listing is replaced or added to outside the library view. */
  readonly listing: Readonly<Ref<number>>
}

type Discovered = Awaited<ReturnType<typeof discoverWorkspace>>

/** `cached`: what this browser remembers of the account. `store` writes there. */
export function driveWorkspace(
  connected: ConnectedWorkspace, extra: Pick<Workspace, 'accountSignal' | 'pick' | 'pickFolder'>,
  cached: { shared: CachedShared[]; recent: CachedRecent[]; documents: DriveDocument[]; folders: CachedFolder[]; listing?: { path?: DriveFile[] } },
  store: ReturnType<typeof driveViewWriter>,
): Workspace {
  const documents = createDocumentCache(connected, cached.documents, store)
  const folders = new Map(cached.folders.map(folder => [folder.path.at(-1)!.id, folder]))
  const samePath = (a: readonly DriveFile[], b: readonly DriveFile[]) =>
    a.length === b.length && a.every((folder, i) => folder.id === b[i].id)
  function keepFolder(path: DriveFile[], files: DriveFile[]) {
    const folder = { path, files }
    folders.set(path.at(-1)!.id, folder)
    void store.folder(folder)
  }
  // Keep remembered listings in step with a change the library made itself.
  function withoutItem(id: string, from?: string) {
    for (const folder of folders.values()) {
      if ((from === undefined || folder.path.at(-1)!.id === from) && folder.files.some(file => file.id === id)) {
        keepFolder(folder.path, folder.files.filter(file => file.id !== id))
      }
    }
  }
  /** Trashed, restored or deleted forever here. Drive's own list of the trash can lag behind, but the file itself answers at once. */
  const touched = new Set<string>()
  const changes = listingChanges()
  const known = new Map<string, DriveReference>(connected.files.filter(isDocument).map(file => [file.id, file]))
  const { recent, ...recents } = driveRecent(connected, cached.recent, store, known, changes)
  const { shared, ...borrowed } = driveShared(connected, cached.shared, store, known, documents, lost)
  const state = Object.assign(connected, {
    shared,
    recent,
    ...extra,
    documents,
    known,
    path: cached.listing?.path?.[0] && [connected.breakdowns.id, connected.videos.id].includes(cached.listing.path[0].id)
      ? cached.listing.path : [connected.breakdowns],
    listing: ref(0),
  })
  function keepListing() {
    const { account, root, videos, breakdowns, files, path } = state
    void store.listing({ account, root, videos, breakdowns, files, path: [...path] })
  }
  // A changed root listing stays in the five-minute sweep if the sweep was covering it.
  function setRoot(files: DriveFile[]) {
    documents.follow(state.files, files)
    state.files = files
    keepListing()
  }
  /**
   * Forget a document this account can't open any more, everywhere the library holds it.
   * What another tab stored after `since`, when the check that found this began, stays.
   */
  function lost(id: string, since = Infinity) {
    known.delete(id)
    recents.drop(id)
    borrowed.drop(id, since)
    documents.forget(id)
  }
  return Object.assign(state, {
    browsed(next: DriveFile[], items: DriveFile[], confirmed = true) {
      state.path = next
      if (confirmed) keepFolder(next, items)
      keepListing()
      if (next[0].id !== state.breakdowns.id) return
      if (next.length === 1 && confirmed) {
        state.files = items
        keepListing()
      }
      for (const item of items.filter(isDocument)) known.set(item.id, item)
      documents.show(items)
    },
    listed(next: DriveFile[], items: DriveFile[]) {
      keepFolder(next, items)
    },
    asking() {
      const since = changes.asking()
      return (folder: DriveFile, files: DriveFile[]) => changes.upToDate(folder.id, files, since)
    },
    returning: changes.returning,
    remembered(path: readonly DriveFile[]) {
      if (samePath(path, [state.breakdowns])) return state.files
      const folder = folders.get(path.at(-1)?.id ?? '')
      return folder && samePath(folder.path, path) ? folder.files : undefined
    },
    discovered(result: Pick<Discovered, 'root' | 'videos' | 'breakdowns' | 'files'>) {
      // Discovery started together with this view, so everything that left or arrived did so after it asked.
      const files = changes.upToDate(result.breakdowns.id, result.files, 0)
      const sweeping = state.path.length === 1 && state.path[0].id === state.breakdowns.id
      Object.assign(state, { root: result.root, videos: result.videos, breakdowns: result.breakdowns })
      if (![state.breakdowns.id, state.videos.id].includes(state.path[0].id)) state.path = [state.breakdowns]
      for (const item of files.filter(isDocument)) known.set(item.id, item)
      if (sweeping) documents.show(files)
      state.files = files
      keepListing()
      state.listing.value++
    },
    async references() {
      // A copy: this tab doesn't check other tabs' entries, so it must not hold on to them.
      const remembered = await readShared(state.account.permissionId)
      return new Map<string, DriveReference>([...remembered.map(file => [file.id, file] as const), ...state.known])
    },
    selected(file: DriveFile) {
      known.set(file.id, file)
    },
    refreshShared: borrowed.refresh,
    refreshRecent: recents.refresh,
    opened: borrowed.keep,
    viewed: recents.viewed,
    openFailed(id: string, cause: unknown) {
      if (cannotOpen(cause)) recents.drop(id)
    },
    added(file: DriveFile, path: readonly DriveFile[] = [state.breakdowns]) {
      const files = this.remembered(path)
      if (file.mimeType === folderType && files?.some(item => item.id === file.id)) return
      if (isDocument(file)) known.set(file.id, file)
      changes.added(file, path.at(-1)!.id)
      const next = files && [file, ...files.filter(item => item.id !== file.id)]
      if (next && path.length === 1 && path[0].id === state.breakdowns.id) setRoot(next)
      // A folder never visited loads from Drive when it is opened.
      else if (next) keepFolder([...path], next)
      state.listing.value++
    },
    moved(item: DriveFile, from: DriveFile, to: readonly DriveFile[]) {
      if (from.id === state.breakdowns.id) setRoot(state.files.filter(file => file.id !== item.id))
      changes.moved(item.id, from.id, to.at(-1)!.id)
      withoutItem(item.id, from.id)
      this.added(item, to)
    },
    renamed(file: DriveFile) {
      const named = <T extends DriveFile>(item: T) => item.id === file.id ? { ...item, name: file.name } : item
      const has = (files: readonly DriveFile[]) => files.some(item => item.id === file.id)
      const reference = known.get(file.id)
      if (reference) known.set(file.id, { ...reference, ...file })
      if (has(state.files)) setRoot(state.files.map(named))
      for (const folder of folders.values()) if (has(folder.files)) keepFolder(folder.path, folder.files.map(named))
      if (has(recent.value)) recents.set(recent.value.map(named))
      const tile = borrowed.find(file.id)
      if (tile) borrowed.keep(named(tile))
      state.listing.value++
    },
    removed(id: string, inside: readonly DriveFile[] = []) {
      touched.add(id)
      changes.trashed(id, inside)
      withoutItem(id)
      setRoot(state.files.filter(item => item.id !== id))
      lost(id)
      // The remembered listings of the folder itself stay, for when it comes back.
      for (const item of inside) lost(item.id)
    },
    restored(file: DriveFile) {
      touched.add(file.id)
      for (const item of changes.restored(file)) if (isDocument(item)) known.set(item.id, item)
      const parent = file.parents?.[0] ?? ''
      const path = [state.breakdowns, state.videos].find(root => root.id === parent) ?? folders.get(parent)?.path
      if (path) this.added(file, 'id' in path ? [path] : path)
      else {
        changes.added(file)
        state.listing.value++
      }
      if (isDocument(file)) documents.read(file).catch(() => {})
    },
    purged(id: string) {
      touched.add(id)
    },
    async trash(attempt: AbortSignal) {
      const signal = untilAny(connected.signal, attempt)
      const { drive } = connected
      const files = new Map((await everyPage((token, attempt) => drive.listTrashed(token, attempt), signal)).map(file => [file.id, file]))
      for (const id of touched) {
        const file = await drive.get(id).catch(cause => {
          if (cause instanceof FileUnavailable) return undefined
          throw cause
        })
        signal.throwIfAborted()
        if (file?.explicitlyTrashed) files.set(id, file)
        else files.delete(id)
      }
      const deletedAt = (file: DriveFile) => Date.parse(file.appProperties?.deletedAt ?? '') || 0
      // Someone else's file that its owner put in the trash is none of this account's business.
      return [...files.values()].filter(({ capabilities }) => capabilities?.canUntrash || capabilities?.canDelete)
        .sort((a, b) => deletedAt(b) - deletedAt(a) || a.name.localeCompare(b.name))
    },
  })
}
