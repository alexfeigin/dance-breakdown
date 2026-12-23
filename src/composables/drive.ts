import { clearVideoCache } from '../lib/videoCache'
import { computed, ref, shallowRef, type Ref, type ShallowRef } from 'vue'
import { discoverWorkspace, driveExpiredMessage, googleDrive, type DriveFile, type ConnectedWorkspace } from '../lib/drive'
import { isDocument, sharedDocuments, withKey } from '../lib/driveLibrary'
import { MissingFile, TrashedFile } from '../lib/fileTransfers'
import { createDocumentCache } from './documentCache'
import { ask } from './confirmation'
import { authorize, prepareGoogle } from '../lib/googleAuth'
import { UserFacingError } from '../lib/userFacingError'
import { pickFiles } from '../lib/googlePicker'
import { forgetSession, forgetToken, rememberedHint, rememberedToken, rememberGrant } from '../lib/rememberedGrant'
import type { DriveReference } from '../lib/types'
import { driveViewWriter, loadDriveView, readShared, wipeDriveViews, type CachedDocument, type CachedFolder, type CachedShared } from '../lib/driveViewCache'

/**
 * A connected grant and the library state it holds. The methods below are the
 * only writers of that state: `shared`, `known`, `recent`, `path` and the root `files`.
 */
export type Workspace = ConnectedWorkspace & {
  documents: ReturnType<typeof createDocumentCache>
  /** Google Picker: the files selected, or none when it is cancelled. */
  pick(signal: AbortSignal, linkedIds?: readonly string[]): ReturnType<typeof pickFiles>
  /** Breakdowns shared with this account, as last listed by Drive or opened here. */
  readonly shared: Readonly<ShallowRef<readonly DriveFile[]>>
  /** Brings `shared` up to date with Drive. Rejects, changing nothing, when Drive's list can't be read in full. */
  refreshShared(attempt: AbortSignal): Promise<void>
  readonly known: ReadonlyMap<string, DriveReference>
  /** `known`, with the shared Breakdowns every tab has remembered by now. Rejects when those can't be read. */
  references(): Promise<ReadonlyMap<string, DriveReference>>
  readonly recent: readonly DriveFile[]
  readonly path: readonly DriveFile[]
  /**
   * Shows a folder listing. A confirmed listing is also remembered; a remembered
   * one shown before its refresh is not. Only Breakdowns listings change which
   * documents the cache refreshes.
   */
  browsed(path: DriveFile[], items: DriveFile[], confirmed?: boolean): void
  /** Remembers a checked listing without showing it, as in the video chooser. */
  listed(path: DriveFile[], items: DriveFile[]): void
  /** The remembered children of this exact path, if it was visited. */
  remembered(path: readonly DriveFile[]): DriveFile[] | undefined
  /** A document selected outside the library, such as in Google Picker. */
  selected(file: DriveFile): void
  /** A document read successfully from Drive. */
  opened(file: DriveFile): void
  /** A new document in the Breakdowns folder. */
  added(file: DriveFile): void
  /** An item that left the folder it was listed in. */
  moved(item: DriveFile, from: DriveFile): void
  /** A document moved to Drive trash. */
  removed(id: string): void
  /** Folders and root listing confirmed by discovery after a remembered view was shown. */
  discovered(result: Pick<ConnectedWorkspace, 'root' | 'videos' | 'breakdowns' | 'files'>): void
  /** Changes when the root listing is replaced outside the library view. */
  readonly listing: Readonly<Ref<number>>
}

type Discovered = Awaited<ReturnType<typeof discoverWorkspace>>

function library(
  connected: ConnectedWorkspace, extra: Pick<Workspace, 'pick'>,
  cached: { shared: CachedShared[]; documents: CachedDocument[]; folders: CachedFolder[]; listing?: { path?: DriveFile[] } },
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
  const state = Object.assign(connected, {
    shared,
    ...extra,
    documents,
    known: new Map<string, DriveReference>(connected.files.filter(isDocument).map(file => [file.id, file])),
    recent: [] as DriveFile[],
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
    state.recent = state.recent.filter(item => item.id !== id)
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
    remembered(path: readonly DriveFile[]) {
      if (samePath(path, [state.breakdowns])) return state.files
      const folder = folders.get(path.at(-1)?.id ?? '')
      return folder && samePath(folder.path, path) ? folder.files : undefined
    },
    discovered(result: Pick<Discovered, 'root' | 'videos' | 'breakdowns' | 'files'>) {
      const sweeping = state.path.length === 1 && state.path[0].id === state.breakdowns.id
      Object.assign(state, { root: result.root, videos: result.videos, breakdowns: result.breakdowns })
      if (![state.breakdowns.id, state.videos.id].includes(state.path[0].id)) state.path = [state.breakdowns]
      for (const item of result.files.filter(isDocument)) state.known.set(item.id, item)
      if (sweeping) documents.show(result.files)
      state.files = result.files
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
      state.recent = [file, ...state.recent.filter(item => item.id !== file.id)].slice(0, 6)
    },
    added(file: DriveFile) {
      setRoot([file, ...state.files.filter(item => item.id !== file.id)])
    },
    moved(item: DriveFile, from: DriveFile) {
      if (from.id === state.breakdowns.id) setRoot(state.files.filter(file => file.id !== item.id))
      withoutItem(item.id, from.id)
    },
    removed(id: string) {
      withoutItem(id)
      setRoot(state.files.filter(item => item.id !== id))
      lost(id)
    },
  })
}

export function createDriveSession(login = authorize, api = googleDrive) {
  const workspace = shallowRef<Workspace>()
  const connecting = ref(false)
  const info = ref('')
  const failure = ref('')
  const expired = ref(false)
  const error = computed(() => {
    if (!expired.value || connecting.value) return failure.value
    return [driveExpiredMessage, failure.value].filter(Boolean).join(' ')
  })
  let attempt: AbortController | undefined
  let active: AbortController | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined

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
    const remembered = rememberedToken()
    if (!remembered || workspace.value || attempt) return
    if (remembered === 'expired') {
      // Say why the workspace is gone. The next click reconnects the same account.
      forgetToken()
      expired.value = true
      return
    }
    void start(async () => remembered)
  }

  function clearGrant() {
    clearTimeout(expiry)
    // The grant ended, so a reload must not bring it back.
    if (active) forgetToken()
    active?.abort()
    active = undefined
    workspace.value = undefined
  }

  function cancel() {
    if (attempt && attempt === active) clearGrant()
    else attempt?.abort()
    attempt = undefined
    connecting.value = false
    failure.value = ''
    info.value = ''
  }

  function disconnect() {
    cancel()
    clearGrant()
    forgetSession()
    expired.value = false
    // Callers that leave the page next, such as reset, wait for the wipe.
    return Promise.all([wipeDriveViews(), clearVideoCache()])
  }

  function connect() {
    // Switching shows the chooser. Otherwise Google can reconnect the last account directly.
    const hint = workspace.value ? undefined : rememberedHint()
    return start(async signal => {
      const grant = await login(signal, hint)
      return grant && { token: grant.access_token, expiresAt: Date.now() + Number(grant.expires_in) * 1000 }
    })
  }

  // `obtain` runs synchronously inside the caller, so a click keeps its popup activation.
  async function start(obtain: (signal: AbortSignal) => Promise<{ token: string; expiresAt: number; account?: string } | null>) {
    cancel()
    const controller = new AbortController()
    const { signal } = controller
    attempt = controller
    connecting.value = true
    try {
      const grant = await obtain(signal)
      if (signal.aborted) return
      if (!grant) {
        info.value = 'Google sign-in is ready. Select Open from Google Drive again.'
        return
      }

      // Keep the previous grant alive until the user chooses an account.
      clearGrant()
      active = controller
      expired.value = false
      expiry = setTimeout(() => {
        if (active !== controller) return
        if (attempt === controller) cancel()
        else {
          clearGrant()
          failure.value = ''
          info.value = ''
        }
        expired.value = true
      }, grant.expiresAt - Date.now())
      const drive = api(grant.token, signal)
      const extra = {
        pick: (attempt: AbortSignal, linkedIds?: readonly string[]) => pickFiles(grant.token, AbortSignal.any([signal, attempt]), linkedIds),
      }
      const writer = (account: string) => driveViewWriter(account, () => !signal.aborted && active === controller)
      if (grant.account) {
        // A restored grant shows this account's last view at once. Discovery
        // then revalidates it within the same grant, and a failure hides it.
        const cached = await loadDriveView(grant.account)
        if (signal.aborted) return
        if (cached.listing?.account.permissionId === grant.account) {
          workspace.value = library({ ...cached.listing, drive, signal }, extra, cached, writer(grant.account))
          connecting.value = false
        }
      }
      const result = await discoverWorkspace(drive, localStorage, signal, message => ask({
        title: 'Replace Drive folder?', message, action: 'Continue',
      }, signal))
      if (signal.aborted) return
      const account = result.account.permissionId
      rememberGrant(grant.token, grant.expiresAt, account, result.account.emailAddress)
      const shown = workspace.value
      // Same folders: update in place so open views keep their state. Replaced folders get a new workspace.
      if (shown?.signal === signal && shown.account.permissionId === account
        && shown.breakdowns.id === result.breakdowns.id && shown.videos.id === result.videos.id) shown.discovered(result)
      else {
        const cached = await loadDriveView(account)
        if (signal.aborted) return
        workspace.value = library({ ...result, drive, signal }, extra, cached, writer(account))
        workspace.value.discovered(result)
      }
    } catch (cause) {
      if (signal.aborted) return
      if (active === controller) clearGrant()
      failure.value = cause instanceof UserFacingError ? cause.message : 'Could not connect to Drive. Check your connection and try again.'
    } finally {
      if (attempt === controller) {
        attempt = undefined
        connecting.value = false
      }
    }
  }
  return { workspace, connecting, error, info, prepare, connect, cancel, disconnect }
}

export const driveSession = createDriveSession()
