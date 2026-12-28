import { clearVideoCache } from '../lib/video/videoCache'
import { ref, shallowRef, watch, type Ref, type ShallowRef } from 'vue'
import { discoverWorkspace, everyPage, folderType, type DriveFile, type ConnectedWorkspace } from '../lib/drive/drive'
import { googleDrive } from '../lib/drive/driveClient'
import { FileUnavailable, cannotOpen, MissingFile, TrashedFile, GrantExpired } from '../lib/drive/driveErrors'
import { isDocument, sharedDocuments, viewedDocuments, withKey } from '../lib/drive/driveLibrary'
import { createDocumentCache } from './documentCache'
import { ask } from './confirmation'
import { authorize, prepareGoogle, SignInClosed } from '../lib/drive/googleAuth'
import { explain } from '../lib/userFacingError'
import { pickFiles, pickFolder } from '../lib/drive/googlePicker'
import { forgetSession, forgetToken, rememberedAccount, rememberedHint, rememberedSession, rememberedToken, rememberGrant, watchRemembered } from '../lib/drive/rememberedGrant'
import { timings } from '../lib/timings'
import type { DriveReference } from '../lib/breakdown/types'
import { driveViewWriter, loadDriveView, newestFirst, readRecent, readShared, wipeDriveViews, type CachedDocument, type CachedFolder, type CachedRecent, type CachedShared } from '../lib/drive/driveViewCache'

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

const recentLimit = 6
/** How long before a connection expires an ordinary action renews it. Saving then goes on without a gap. */
const renewEarly = 5 * 60_000
/** Drive's listings were late by one to two seconds after a change. A listing requested within this time doesn't undo one. */
const listingLag = 10_000

/**
 * The account this tab belongs to, while it has no connection. `view` is its library as last seen. Its
 * grant has ended, so everything that needs Drive rejects and nothing is written. It is missing until it
 * is read from this browser, or when there is nothing to read.
 */
export interface Lapsed { account: string; email?: string; view?: Workspace }

type Discovered = Awaited<ReturnType<typeof discoverWorkspace>>

function library(
  connected: ConnectedWorkspace, extra: Pick<Workspace, 'accountSignal' | 'pick' | 'pickFolder'>,
  cached: { shared: CachedShared[]; recent: CachedRecent[]; documents: CachedDocument[]; folders: CachedFolder[]; listing?: { path?: DriveFile[] } },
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
  // When each item last left each folder, or under `trashed` all of them. Coming back to a folder clears it.
  const trashed = Symbol('trashed')
  const left = new Map<string, Map<string | typeof trashed, number>>()
  /** Counts what left and arrived, to tell what happened after a listing was requested. */
  let changes = 0
  /** The changes that Drive's listings can still miss, with when they were made. */
  const fresh: { change: number; time: number }[] = []
  let old = 0
  function changed() {
    fresh.push({ change: ++changes, time: Date.now() })
    return changes
  }
  /** The last change that a listing requested now has for certain. */
  function listedUntil() {
    while (fresh.length && Date.now() - fresh[0].time >= listingLag) old = fresh.shift()!.change
    return old
  }
  // Folders restored here, with when. What is in them stays marked as trashed for a moment.
  const returned = new Map<string, number>()
  // What went to the trash with each folder, to know it again when the folder is restored.
  const trashedWith = new Map<string, readonly DriveFile[]>()
  const leftSince = (id: string, from: string | typeof trashed, since: number) => (left.get(id)?.get(from) ?? 0) > since
  // Documents and folders added here, with when. A listing requested before that misses them.
  const arrivals = new Map<string, { file: DriveFile; folder: string; at: number }>()
  /** A listing requested at `since`, with what was added and without what left here meanwhile. */
  function upToDate(folder: string, files: DriveFile[], since: number) {
    const listed = files.filter(({ id }) => !leftSince(id, trashed, since) && !leftSince(id, folder, since))
    const missed = [...arrivals.values()].filter(({ file: { id }, folder: to, at }) => to === folder && at > since
      && !files.some(file => file.id === id) && !leftSince(id, trashed, at) && !leftSince(id, folder, at))
    return missed.length ? [...missed.map(({ file }) => file).reverse(), ...listed] : listed
  }
  // Keep remembered listings in step with a change the library made itself.
  function withoutItem(id: string, from?: string) {
    left.set(id, (left.get(id) ?? new Map()).set(from ?? trashed, changed()))
    for (const folder of folders.values()) {
      if ((from === undefined || folder.path.at(-1)!.id === from) && folder.files.some(file => file.id === id)) {
        keepFolder(folder.path, folder.files.filter(file => file.id !== id))
      }
    }
  }
  /** Trashed, restored or deleted forever here. Drive's own list of the trash can lag behind, but the file itself answers at once. */
  const touched = new Set<string>()
  const shared = shallowRef<readonly DriveFile[]>(cached.shared.filter((file): file is DriveFile => !!file.name && file.ownedByMe === false))
  const findShared = (id: string) => shared.value.find(file => file.id === id)
  // Remembered without a tile, because they can still use a Video: files opened before #17, of which only
  // the ID and key are known until Drive answers, and files whose ownership moved to this account.
  const untiled = new Map<string, DriveReference>(cached.shared.filter(file => !findShared(file.id)).map(file => [file.id, file]))
  function keepShared(file: DriveFile) {
    state.known.set(file.id, file)
    const mine = file.ownedByMe !== false
    if (mine && !findShared(file.id) && !untiled.has(file.id)) return
    const others = shared.value.filter(item => item.id !== file.id)
    if (mine) untiled.set(file.id, file)
    else untiled.delete(file.id)
    shared.value = mine ? others : [...others, file]
    void store.shared(file)
  }
  const recent = shallowRef<readonly DriveFile[]>([])
  const findRecent = (id: string) => recent.value.find(file => file.id === id)
  function setRecent(files: Iterable<DriveFile>) {
    recent.value = newestFirst(files).slice(0, recentLimit)
    // What makes room is decided by everything stored, which can be newer than what this tab knows.
    void store.recent(recent.value, recentLimit)
  }
  /** Lost access. What another tab stored after `since`, when the check that found this began, stays. */
  function withoutRecent(id: string, since = Infinity) {
    recent.value = recent.value.filter(item => item.id !== id)
    void store.dropRecent(id, since)
  }
  recent.value = newestFirst(cached.recent).slice(0, recentLimit)
  const state = Object.assign(connected, {
    shared,
    recent,
    ...extra,
    documents,
    known: new Map<string, DriveReference>(connected.files.filter(isDocument).map(file => [file.id, file])),
    path: cached.listing?.path?.[0] && [connected.breakdowns.id, connected.videos.id].includes(cached.listing.path[0].id)
      ? cached.listing.path : [connected.breakdowns],
    listing: ref(0),
  })
  for (const file of cached.shared) state.known.set(file.id, file)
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
    state.known.delete(id)
    withoutRecent(id)
    if (untiled.delete(id) || findShared(id)) {
      shared.value = shared.value.filter(item => item.id !== id)
      void store.dropShared(id, since)
    }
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
      for (const item of items.filter(isDocument)) state.known.set(item.id, item)
      documents.show(items)
    },
    listed(next: DriveFile[], items: DriveFile[]) {
      keepFolder(next, items)
    },
    asking() {
      const since = listedUntil()
      return (folder: DriveFile, files: DriveFile[]) => upToDate(folder.id, files, since)
    },
    returning(path: readonly DriveFile[]) {
      const wait = Math.max(0, ...path.map(({ id }) => (returned.get(id) ?? 0) + timings.returnToListing - Date.now()))
      return wait ? new Promise<void>(resolve => setTimeout(resolve, wait)) : undefined
    },
    remembered(path: readonly DriveFile[]) {
      if (samePath(path, [state.breakdowns])) return state.files
      const folder = folders.get(path.at(-1)?.id ?? '')
      return folder && samePath(folder.path, path) ? folder.files : undefined
    },
    discovered(result: Pick<Discovered, 'root' | 'videos' | 'breakdowns' | 'files'>) {
      // Discovery started together with this view, so everything that left or arrived did so after it asked.
      const files = upToDate(result.breakdowns.id, result.files, 0)
      const sweeping = state.path.length === 1 && state.path[0].id === state.breakdowns.id
      Object.assign(state, { root: result.root, videos: result.videos, breakdowns: result.breakdowns })
      if (![state.breakdowns.id, state.videos.id].includes(state.path[0].id)) state.path = [state.breakdowns]
      for (const item of files.filter(isDocument)) state.known.set(item.id, item)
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
      state.known.set(file.id, file)
    },
    async refreshShared(attempt: AbortSignal) {
      const signal = AbortSignal.any([connected.signal, attempt])
      const listed = await sharedDocuments(connected.drive, signal)
      signal.throwIfAborted()
      // Drive's list lags behind approvals and removals by a minute or more. The
      // file itself answers at once, so it decides about every listed or shown document.
      const files = new Map([...shared.value, ...listed].map(file => [file.id, file]))
      const queue = new Map<string, DriveReference>([...untiled, ...files]).values()
      async function worker() {
        for (const file of queue) {
          if (signal.aborted) return
          const shown = findShared(file.id)
          const ref = withKey(file, shown, untiled.get(file.id))
          const since = Date.now()
          let current = files.get(file.id) && withKey(files.get(file.id)!, ref)
          try {
            current = (await documents.read(ref, true)).file
          } catch (error) {
            if (signal.aborted) return
            // Only a confirmed 404 or trash is lost access. Opening it again meanwhile replaces `shown`.
            if (error instanceof MissingFile || error instanceof TrashedFile) {
              if (findShared(file.id) === shown) lost(file.id, since)
              continue
            }
          }
          if (signal.aborted) return
          if (current) keepShared(current)
        }
      }
      await Promise.all(Array.from({ length: 3 }, worker))
    },
    opened(file: DriveFile) {
      keepShared(file)
    },
    viewed(file: DriveFile) {
      const time = new Date().toISOString()
      setRecent([{ ...file, viewedByMeTime: time }, ...recent.value.filter(item => item.id !== file.id)])
      connected.drive.view(file, time, connected.signal).catch(() => {})
    },
    openFailed(id: string, cause: unknown) {
      if (cannotOpen(cause)) withoutRecent(id)
    },
    async refreshRecent(attempt: AbortSignal) {
      const signal = AbortSignal.any([connected.signal, attempt])
      const since = Date.now()
      const before = recent.value
      const asked = listedUntil()
      // Another tab can hold the only record of a view that Drive refused.
      const remembered = new Map(newestFirst([...await readRecent(state.account.permissionId), ...before]).reverse()
        .map(file => [file.id, file]))
      signal.throwIfAborted()
      const gone: string[] = []
      const result = new Map<string, DriveFile>()
      let failure: unknown
      // Drive's list lags behind an open and behind lost access. The file itself answers at once.
      async function check(file: DriveFile) {
        const shown = remembered.get(file.id)
        try {
          const current = await connected.drive.metadata(withKey(file, shown, state.known.get(file.id)), signal)
          if (!current.capabilities?.canDownload) {
            gone.push(file.id)
            return
          }
          // The time this browser sent may not have arrived, or never will.
          const latest = newestFirst([current, file, ...(shown ? [shown] : [])])[0]
          result.set(file.id, { ...current, viewedByMeTime: latest.viewedByMeTime })
        } catch (error) {
          signal.throwIfAborted()
          if (cannotOpen(error)) {
            gone.push(file.id)
            return
          }
          failure ??= error
          result.set(file.id, shown ?? file)
        }
      }
      // Go on to older items until enough of them can be opened.
      const listed = viewedDocuments(connected.drive, signal)
      const checked = new Set<string>()
      let found = 0
      while (found < recentLimit) {
        const batch: DriveFile[] = []
        while (batch.length < recentLimit) {
          const next = await listed.next()
          if (next.done) break
          if (!checked.has(next.value.id)) batch.push(next.value)
          checked.add(next.value.id)
        }
        if (!batch.length) break
        await Promise.all(batch.map(check))
        found = result.size
      }
      await Promise.all([...remembered.values()].filter(file => !checked.has(file.id)).map(check))
      signal.throwIfAborted()
      // What was opened, or found to be gone, during the check is newer than the check.
      for (const file of recent.value) if (!before.includes(file)) result.set(file.id, file)
      for (const file of before) if (!findRecent(file.id)) result.delete(file.id)
      // Trashed here after its own check, while others were still being checked. A move keeps it.
      for (const { id } of result.values()) if (leftSince(id, trashed, asked)) result.delete(id)
      for (const id of gone) if (!result.has(id)) withoutRecent(id, since)
      setRecent(result.values())
      if (failure) throw failure
    },
    added(file: DriveFile, path: readonly DriveFile[] = [state.breakdowns]) {
      const files = this.remembered(path)
      if (file.mimeType === folderType && files?.some(item => item.id === file.id)) return
      if (isDocument(file)) state.known.set(file.id, file)
      arrivals.set(file.id, { file, folder: path.at(-1)!.id, at: changed() })
      const next = files && [file, ...files.filter(item => item.id !== file.id)]
      if (next && path.length === 1 && path[0].id === state.breakdowns.id) setRoot(next)
      // A folder never visited loads from Drive when it is opened.
      else if (next) keepFolder([...path], next)
      state.listing.value++
    },
    moved(item: DriveFile, from: DriveFile, to: readonly DriveFile[]) {
      if (from.id === state.breakdowns.id) setRoot(state.files.filter(file => file.id !== item.id))
      withoutItem(item.id, from.id)
      left.get(item.id)!.delete(to.at(-1)!.id)
      this.added(item, to)
    },
    renamed(file: DriveFile) {
      const named = <T extends DriveFile>(item: T) => item.id === file.id ? { ...item, name: file.name } : item
      const has = (files: readonly DriveFile[]) => files.some(item => item.id === file.id)
      const known = state.known.get(file.id)
      if (known) state.known.set(file.id, { ...known, ...file })
      if (has(state.files)) setRoot(state.files.map(named))
      for (const folder of folders.values()) if (has(folder.files)) keepFolder(folder.path, folder.files.map(named))
      if (has(recent.value)) setRecent(recent.value.map(named))
      const borrowed = findShared(file.id)
      if (borrowed) keepShared(named(borrowed))
      state.listing.value++
    },
    removed(id: string, inside: readonly DriveFile[] = []) {
      touched.add(id)
      trashedWith.set(id, inside)
      withoutItem(id)
      setRoot(state.files.filter(item => item.id !== id))
      lost(id)
      // The remembered listings of the folder itself stay, for when it comes back.
      for (const item of inside) {
        left.set(item.id, (left.get(item.id) ?? new Map()).set(trashed, changed()))
        lost(item.id)
      }
    },
    restored(file: DriveFile) {
      touched.add(file.id)
      // A listing asked for before the deletion has it, rightly by now. One asked for in between gets it below.
      left.get(file.id)?.delete(trashed)
      if (file.mimeType === folderType) returned.set(file.id, Date.now())
      for (const item of trashedWith.get(file.id) ?? []) {
        left.get(item.id)?.delete(trashed)
        arrivals.set(item.id, { file: item, folder: item.parents?.[0] ?? '', at: changed() })
        if (isDocument(item)) state.known.set(item.id, item)
      }
      trashedWith.delete(file.id)
      const parent = file.parents?.[0] ?? ''
      const path = [state.breakdowns, state.videos].find(root => root.id === parent) ?? folders.get(parent)?.path
      if (path) this.added(file, 'id' in path ? [path] : path)
      else {
        arrivals.set(file.id, { file, folder: parent, at: changed() })
        state.listing.value++
      }
      if (isDocument(file)) documents.read(file).catch(() => {})
    },
    purged(id: string) {
      touched.add(id)
    },
    async trash(attempt: AbortSignal) {
      const signal = AbortSignal.any([connected.signal, attempt])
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

export function createDriveSession(login = authorize, api = googleDrive) {
  const workspace = shallowRef<Workspace>()
  const connecting = ref(false)
  const info = ref('')
  const failure = ref('')
  /**
   * Set when this tab had an account and its connection ended or, until it shows one, from what this
   * browser remembered when the page loaded. When another tab switches accounts, this becomes the new
   * one until it is connected here. A new workspace or Disconnect, in any tab, clears it.
   */
  const lapsed = shallowRef<Lapsed>()
  /** The account whose library is, or was last, on screen. */
  let current: { account: string; lifetime: AbortController } | undefined
  function accountSignal(account: string) {
    if (current?.account !== account) {
      current?.lifetime.abort()
      current = { account, lifetime: new AbortController() }
    }
    return current.lifetime.signal
  }
  let attempt: AbortController | undefined
  let active: AbortController | undefined
  /** The token of the active grant. A renewal replaces it, and everything on screen goes on. */
  let grant: { token: string; expiresAt: number } | undefined
  /**
   * Google's window was opened since the connection was last there, by a button or an ordinary click. Until it leads
   * to a connection, only a button opens it again, also if it was blocked, closed, cancelled or used for another account.
   */
  let spent = false
  let extending = false
  /** The active grant follows another tab's switch and isn't confirmed here yet. Only that tab, or Google, ends its token. */
  let following = false
  let expiry: ReturnType<typeof setTimeout> | undefined

  /** What the browser remembered when this tab last looked, to notice what another tab changed. */
  let seen = rememberedSession()
  watchRemembered(forgotten => {
    const before = seen
    seen = rememberedSession()
    if (forgotten || (before && seen === null)) return disconnectedElsewhere()
    if (seen === before) return
    const account = rememberedAccount()
    const mine = workspace.value?.account.permissionId ?? lapsed.value?.account
    // An expired or renewed token of the same account changes nothing here. A tab without an account doesn't take one.
    if (account && mine && account !== mine) switchedElsewhere(account)
  })

  /** Another tab disconnected. Attempts that began before that end too. */
  function disconnectedElsewhere() {
    // An attempt here can have finished just before this tab heard of it. Forget that, but nothing newer from another tab.
    const remembered = rememberedToken()
    if (grant && typeof remembered === 'object' && remembered.token === grant.token) forgetHere()
    endSession()
    // What this tab was still writing, or playing, was out of reach for the tab that disconnected.
    if (rememberedSession() === null) void forgetContent()
  }

  /** Another tab connected a different account. Go on with that one, as a reload would. */
  function switchedElsewhere(account: string) {
    endSession()
    lapsed.value = { account, email: rememberedHint() }
    resume(lapsed.value, true)
  }

  let restored = false
  function prepare() {
    // Local editing stays available when sign-in fails to load. A click will retry.
    prepareGoogle()?.catch(() => {})
    restore()
  }

  /** Once per page: reconnect from a remembered, unexpired grant without a popup. */
  function restore() {
    if (restored) return
    restored = true
    if (workspace.value || attempt) return
    const account = rememberedAccount()
    // At once, so that the page never offers a first connection to someone who has an account.
    if (account) lapsed.value = { account, email: rememberedHint() }
    seen = rememberedSession()
    resume(lapsed.value)
  }

  /** Connect with the remembered token or, without a usable one, show what is remembered of the account. */
  function resume(current?: Lapsed, follow = false) {
    const remembered = rememberedToken()
    if (typeof remembered === 'object') {
      void start(async () => remembered, follow)
      return
    }
    if (remembered === 'expired') forgetToken()
    if (current) void showRemembered(current)
  }

  /** No connection: show the account's library as this browser remembers it. */
  async function showRemembered(current: Lapsed) {
    const { account } = current
    const cached = await loadDriveView(account)
    // A connection or Disconnect can come first.
    if (lapsed.value !== current || cached.listing?.account.permissionId !== account) return
    const signal = AbortSignal.abort()
    lapsed.value = { ...current, view: library({ ...cached.listing, drive: googleDrive(() => '', signal), signal },
      { accountSignal: accountSignal(account), pick: () => Promise.reject(signal.reason), pickFolder: () => Promise.reject(signal.reason) }, cached, driveViewWriter(account, () => false)) }
  }
  function show(next: Workspace) {
    lapsed.value = undefined
    workspace.value = next
  }

  function clearGrant() {
    const ended = workspace.value
    if (ended) lapsed.value = { account: ended.account.permissionId, email: ended.account.emailAddress, view: ended }
    clearTimeout(expiry)
    // The grant ended, so a reload must not bring it back.
    if (active && !following) forgetToken(grant?.token)
    grant = undefined
    following = false
    active?.abort()
    active = undefined
    workspace.value = undefined
  }
  /** The active grant ends with its attempt, and no other takes its place. */
  function abandonGrant() {
    clearGrant()
    // The page load can end here before it has shown the remembered library.
    if (lapsed.value && !lapsed.value.view) void showRemembered(lapsed.value)
  }

  function cancel() {
    if (attempt && attempt === active) abandonGrant()
    else attempt?.abort()
    attempt = undefined
    connecting.value = false
    failure.value = ''
    info.value = ''
  }

  /** Both lifetimes and the account end in this tab. */
  function endSession() {
    cancel()
    clearGrant()
    lapsed.value = undefined
    current?.lifetime.abort()
    current = undefined
  }
  /** A tab doesn't hear of its own changes, so it notes this one. Otherwise it would take it for another tab's. */
  function forgetHere() {
    forgetSession()
    seen = rememberedSession()
  }
  const forgetContent = () => Promise.all([wipeDriveViews(), clearVideoCache()])

  function disconnect() {
    endSession()
    forgetHere()
    // Callers that leave the page next, such as reset, wait for the wipe.
    return forgetContent()
  }

  /** Without a connection, Google can reconnect this tab's account directly. Otherwise it shows the chooser. */
  function connect() {
    return signIn(workspace.value ? undefined : lapsed.value?.email)
  }
  /** Always shows the chooser. */
  function switchAccount() {
    return signIn()
  }
  async function obtain(signal: AbortSignal, hint?: string) {
    spent = true
    const answer = await login(signal, hint)
    // Google's script had to load first, so there was no window.
    if (!answer) spent = false
    return answer && { token: answer.access_token, expiresAt: Date.now() + Number(answer.expires_in) * 1000 }
  }
  const signIn = (hint?: string) => start(signal => obtain(signal, hint))

  /**
   * Bring an expired connection back, or one that is about to expire, for the same account. Call it directly from the
   * user's click, because Google's window needs one. After Disconnect there is no account to do it for.
   */
  function renew() {
    const shown = workspace.value
    const account = shown?.account.permissionId ?? lapsed.value?.account
    const hint = shown?.account.emailAddress ?? lapsed.value?.email
    if (!account || !hint || connecting.value || extending || globalThis.navigator?.onLine === false) return
    if (shown && (!grant || following || grant.expiresAt - Date.now() > renewEarly)) return
    // Another tab may have done it already.
    const remembered = rememberedToken()
    const theirs = typeof remembered === 'object' && remembered.account === account && remembered.token !== grant?.token
      && remembered.expiresAt - Date.now() > renewEarly ? remembered : undefined
    if (!theirs && spent) return
    const get = (signal: AbortSignal) => theirs ? Promise.resolve(theirs) : obtain(signal, hint)
    if (shown) void extend(get, account)
    else void start(get, false, account)
  }

  /** Replace the token of a connection that still works. If that fails, it goes on until it expires. */
  async function extend(get: (signal: AbortSignal) => Promise<{ token: string; expiresAt: number } | null>, account: string) {
    const controller = active!
    const before = rememberedSession()
    extending = true
    try {
      const next = await get(controller.signal)
      if (!next) return
      const user = await api(() => next.token, controller.signal).account()
      if (active !== controller || !grant || user.permissionId !== account) return
      // Another tab may have disconnected or switched, and this tab is yet to hear of it.
      if (before && rememberedSession() === null) return disconnectedElsewhere()
      if ((rememberedAccount() ?? account) !== account) return
      Object.assign(grant, { token: next.token, expiresAt: next.expiresAt })
      arm(controller)
      rememberGrant(next.token, next.expiresAt, account, user.emailAddress)
      seen = rememberedSession()
      spent = false
    } catch { /* Said when it expires. */ } finally {
      extending = false
    }
  }

  function expire(controller: AbortController) {
    if (active !== controller) return
    if (attempt === controller) return cancel()
    clearGrant()
    // From here on an ordinary click can bring it back, unless a window is open already.
    if (!connecting.value) spent = false
    failure.value = ''
    info.value = ''
  }
  function arm(controller: AbortController) {
    clearTimeout(expiry)
    expiry = setTimeout(() => expire(controller), grant!.expiresAt - Date.now())
  }

  /** Resolves once no sign-in is going on, also one that the click being handled is about to start. */
  async function settled() {
    if (!workspace.value) await new Promise(resolve => setTimeout(resolve))
    if (!connecting.value) return
    await new Promise<void>(resolve => {
      const unwatch = watch(connecting, now => {
        if (now) return
        unwatch()
        resolve()
      })
    })
  }

  /**
   * `obtain` runs synchronously inside the caller, so a click keeps its popup activation.
   * Resolves to the workspace that this attempt opened, if it did. With `only`, it is for that account or for none.
   */
  async function start(
    get: (signal: AbortSignal) => Promise<{ token: string; expiresAt: number; account?: string } | null>,
    follow = false, only?: string,
  ): Promise<Workspace | undefined> {
    cancel()
    const controller = new AbortController()
    const { signal } = controller
    attempt = controller
    connecting.value = true
    const before = rememberedSession()
    const accountBefore = rememberedAccount()
    let restoring = false
    try {
      const got = await get(signal)
      if (signal.aborted) return
      restoring = !!got?.account
      if (!got) {
        if (!only) info.value = 'Google sign-in is ready. Click again to continue.'
        return
      }
      if (only && !got.account) {
        const user = await api(() => got.token, signal).account()
        if (signal.aborted) return
        if (user.permissionId !== only) {
          info.value = 'Google answered for another account, so nothing changed here. Choose Reconnect or switch the account.'
          return
        }
      }

      // Keep the previous grant alive until the user chooses an account.
      clearGrant()
      active = controller
      const current = grant = { token: got.token, expiresAt: got.expiresAt }
      following = follow
      arm(controller)
      // Timers stand still while a computer sleeps or a phone keeps the page in the background.
      globalThis.document?.addEventListener('visibilitychange', () => {
        if (Date.now() >= current.expiresAt) expire(controller)
      }, { signal })
      const drive = api(() => current.token, signal, used => {
        // While this attempt is still connecting, its own failure below decides what to say. A token that was replaced says nothing.
        if (attempt !== controller && used === current.token) expire(controller)
      })
      const extra = {
        pick: (attempt: AbortSignal, linkedIds?: readonly string[]) => pickFiles(current.token, AbortSignal.any([signal, attempt]), linkedIds),
        pickFolder: (attempt: AbortSignal, parent: string) => pickFolder(current.token, AbortSignal.any([signal, attempt]), parent),
      }
      const writer = (account: string) => driveViewWriter(account, () => !signal.aborted && active === controller)
      if (got.account) {
        // A restored grant shows this account's last view at once. Discovery
        // then revalidates it within the same grant, and a failure hides it.
        const cached = await loadDriveView(got.account)
        if (signal.aborted) return
        if (cached.listing?.account.permissionId === got.account) {
          show(library({ ...cached.listing, drive, signal }, { ...extra, accountSignal: accountSignal(got.account) }, cached, writer(got.account)))
          connecting.value = false
        }
      }
      const result = await discoverWorkspace(drive, localStorage, signal, message => ask({
        title: 'Replace Drive folder?', message, action: 'Continue',
      }, signal))
      if (signal.aborted) return
      const account = result.account.permissionId
      // Another tab may have changed the connection, and this tab is yet to hear of it.
      if (before && rememberedSession() === null) {
        disconnectedElsewhere()
        return
      }
      const accountNow = rememberedAccount()
      if (!follow && accountNow && accountNow !== accountBefore && accountNow !== account) {
        switchedElsewhere(accountNow)
        return
      }
      const remembered = rememberedToken()
      // A remembered grant never replaces what another tab connected since.
      if (!restoring || (typeof remembered === 'object' && remembered.token === current.token)) {
        rememberGrant(current.token, current.expiresAt, account, result.account.emailAddress)
        seen = rememberedSession()
      }
      following = false
      spent = false
      const shown = workspace.value
      // Same folders: update in place so open views keep their state. Replaced folders get a new workspace.
      if (shown?.signal === signal && shown.account.permissionId === account
        && shown.breakdowns.id === result.breakdowns.id && shown.videos.id === result.videos.id) shown.discovered(result)
      else {
        const cached = await loadDriveView(account)
        if (signal.aborted) return
        // Reconnecting the same account returns to the folder on screen, which can be newer than the stored one.
        const before = lapsed.value?.account === account ? lapsed.value.view : undefined
        const path = before ? [...before.path] : cached.listing?.path
        const next = library({ ...result, drive, signal }, { ...extra, accountSignal: accountSignal(account) }, { ...cached, listing: { path } }, writer(account))
        show(next)
        next.discovered(result)
      }
      return workspace.value
    } catch (cause) {
      if (signal.aborted) return
      if (cause instanceof GrantExpired) following = false
      if (active === controller) abandonGrant()
      // A remembered token that Google no longer accepts is an ordinary expiry. The tiles and Reconnect show it.
      if (restoring && cause instanceof GrantExpired) return
      if (cause instanceof SignInClosed) info.value = only ? 'Google’s window was closed or blocked. Choose Reconnect to go on.' : cause.message
      else failure.value = explain(cause) ?? 'Could not connect to Drive. Check your connection and try again.'
    } finally {
      if (attempt === controller) {
        attempt = undefined
        connecting.value = false
      }
    }
  }
  return { workspace, lapsed, connecting, error: failure, info, prepare, connect, switchAccount, cancel, disconnect, renew, settled }
}

export const driveSession = createDriveSession()
