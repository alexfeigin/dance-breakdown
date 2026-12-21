import { computed, ref, shallowRef } from 'vue'
import { discoverWorkspace, driveExpiredMessage, googleDrive, type DriveFile, type ConnectedWorkspace } from '../lib/drive'
import { isDocument } from '../lib/driveLibrary'
import { createDocumentCache } from './documentCache'
import { ask } from './confirmation'
import { authorize, prepareGoogle } from '../lib/googleAuth'
import { UserFacingError } from '../lib/userFacingError'
import { pickFile } from '../lib/googlePicker'
import { forgetSession, forgetToken, rememberedHint, rememberedToken, rememberGrant } from '../lib/rememberedGrant'
import type { DriveReference } from '../lib/types'

/**
 * A connected grant and the library state it holds. The methods below are the
 * only writers of that state: `known`, `recent`, `path` and the root `files`.
 */
export type Workspace = ConnectedWorkspace & {
  documents: ReturnType<typeof createDocumentCache>
  pick(signal: AbortSignal, linkedId?: string): ReturnType<typeof pickFile>
  readonly known: ReadonlyMap<string, DriveReference>
  readonly recent: readonly DriveFile[]
  readonly path: readonly DriveFile[]
  /** Records a checked folder listing. Only Breakdowns listings change which documents the cache refreshes. */
  browsed(path: DriveFile[], items: DriveFile[]): void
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
}

function library(connected: ConnectedWorkspace, extra: Pick<Workspace, 'pick'>): Workspace {
  const documents = createDocumentCache(connected)
  const state = Object.assign(connected, {
    ...extra,
    documents,
    known: new Map<string, DriveReference>(connected.files.filter(isDocument).map(file => [file.id, file])),
    recent: [] as DriveFile[],
    path: [connected.breakdowns],
  })
  // A changed root listing stays in the five-minute sweep if the sweep was covering it.
  function setRoot(files: DriveFile[]) {
    documents.follow(state.files, files)
    state.files = files
  }
  return Object.assign(state, {
    browsed(next: DriveFile[], items: DriveFile[]) {
      state.path = next
      if (next[0].id !== state.breakdowns.id) return
      if (next.length === 1) state.files = items
      for (const item of items.filter(isDocument)) state.known.set(item.id, item)
      documents.show(items)
    },
    selected(file: DriveFile) {
      state.known.set(file.id, file)
    },
    opened(file: DriveFile) {
      state.known.set(file.id, file)
      state.recent = [file, ...state.recent.filter(item => item.id !== file.id)].slice(0, 6)
    },
    added(file: DriveFile) {
      setRoot([file, ...state.files.filter(item => item.id !== file.id)])
    },
    moved(item: DriveFile, from: DriveFile) {
      if (from.id === state.breakdowns.id) setRoot(state.files.filter(file => file.id !== item.id))
    },
    removed(id: string) {
      state.known.delete(id)
      state.recent = state.recent.filter(item => item.id !== id)
      setRoot(state.files.filter(item => item.id !== id))
      documents.forget(id)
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
  async function start(obtain: (signal: AbortSignal) => Promise<{ token: string; expiresAt: number } | null>) {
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
      const result = await discoverWorkspace(drive, localStorage, signal, message => ask({
        title: 'Replace Drive folder?', message, action: 'Continue',
      }, signal))
      if (signal.aborted) return
      rememberGrant(grant.token, grant.expiresAt, result.account.permissionId, result.account.emailAddress)
      workspace.value = library({ ...result, drive, signal }, {
        pick: (attempt: AbortSignal, linkedId?: string) => pickFile(grant.token, AbortSignal.any([signal, attempt]), linkedId),
      })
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
