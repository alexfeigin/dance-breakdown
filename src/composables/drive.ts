import { computed, ref, shallowRef } from 'vue'
import { discoverWorkspace, driveExpiredMessage, googleDrive, type DriveFile, type ConnectedWorkspace } from '../lib/drive'
import { isDocument } from '../lib/driveLibrary'
import { createDocumentCache } from './documentCache'
import { ask } from './confirmation'
import { authorize, prepareGoogle } from '../lib/googleAuth'
import { UserFacingError } from '../lib/userFacingError'
import { pickFile } from '../lib/googlePicker'
import type { DriveReference } from '../lib/types'

export type Workspace = ConnectedWorkspace & {
  documents: ReturnType<typeof createDocumentCache>
  pick(signal: AbortSignal, linkedId?: string): ReturnType<typeof pickFile>
  known: Map<string, DriveReference>
  recent: DriveFile[]
  path: DriveFile[]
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

  function prepare() {
    // Local editing stays available when sign-in fails to load. A click will retry.
    prepareGoogle()?.catch(() => {})
  }

  function clearGrant() {
    clearTimeout(expiry)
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
    expired.value = false
  }

  async function connect() {
    cancel()
    const controller = new AbortController()
    const { signal } = controller
    attempt = controller
    connecting.value = true
    try {
      const grant = await login(signal)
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
      }, Number(grant.expires_in) * 1000)
      const drive = api(grant.access_token, signal)
      const result = await discoverWorkspace(drive, localStorage, signal, message => ask({
        title: 'Replace Drive folder?', message, action: 'Continue',
      }, signal))
      if (signal.aborted) return
      const connected = { ...result, drive, signal }
      workspace.value = Object.assign(connected, {
        documents: createDocumentCache(connected),
        pick: (attempt: AbortSignal, linkedId?: string) => pickFile(grant.access_token, AbortSignal.any([signal, attempt]), linkedId),
        known: new Map<string, DriveReference>(result.files.filter(isDocument).map(file => [file.id, file])),
        recent: [],
        path: [result.breakdowns],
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
