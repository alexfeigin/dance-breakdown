import { ref, shallowRef } from 'vue'
import { discoverWorkspace, DriveError, googleDrive } from '../lib/drive'
import { authorize } from '../lib/googleAuth'

export function driveSession(login = authorize, api = googleDrive) {
  const workspace = shallowRef<Awaited<ReturnType<typeof discoverWorkspace>>>()
  const connecting = ref(false)
  const error = ref('')
  let current: AbortController | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined

  function disconnect() {
    current?.abort()
    clearTimeout(expiry)
    workspace.value = undefined
    connecting.value = false
    error.value = ''
  }

  async function connect() {
    disconnect()
    current = new AbortController()
    const { signal } = current
    connecting.value = true
    try {
      const grant = await login(signal)
      if (signal.aborted) return
      expiry = setTimeout(() => {
        disconnect()
        error.value = 'Drive access expired. Reconnect to continue.'
      }, Number(grant.expires_in) * 1000)
      const drive = api(grant.access_token, signal)
      const result = await discoverWorkspace(drive, localStorage, signal)
      if (!signal.aborted) workspace.value = result
    } catch (cause) {
      if (signal.aborted) return
      clearTimeout(expiry)
      error.value = cause instanceof DriveError ? cause.message : 'Could not connect to Drive. Check your connection and try again.'
    } finally {
      if (!signal.aborted) connecting.value = false
    }
  }
  return { workspace, connecting, error, connect, disconnect }
}

export const drive = driveSession()
