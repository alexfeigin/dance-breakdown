import { ref, shallowRef } from 'vue'
import { discoverWorkspace, DriveError, googleDrive } from '../lib/drive'
import { authorize } from '../lib/googleAuth'

export function createDriveSession(login = authorize, api = googleDrive) {
  const workspace = shallowRef<Awaited<ReturnType<typeof discoverWorkspace>>>()
  const connecting = ref(false)
  const error = ref('')
  let attempt: AbortController | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined

  function cancel() {
    attempt?.abort()
    if (!workspace.value) clearTimeout(expiry)
    connecting.value = false
    error.value = ''
  }

  function disconnect() {
    cancel()
    clearTimeout(expiry)
    workspace.value = undefined
  }

  async function connect() {
    cancel()
    attempt = new AbortController()
    const { signal } = attempt
    connecting.value = true
    try {
      const grant = await login(signal)
      if (signal.aborted) return
      // Until the chooser succeeds, cancellation can return to the previous workspace.
      clearTimeout(expiry)
      workspace.value = undefined
      expiry = setTimeout(() => {
        workspace.value = undefined
        if (attempt?.signal === signal) cancel()
        else if (connecting.value) return
        error.value = 'Drive access expired. Reconnect to continue.'
      }, Number(grant.expires_in) * 1000)
      const result = await discoverWorkspace(api(grant.access_token, signal), localStorage, signal, message => window.confirm(message))
      if (!signal.aborted) workspace.value = result
    } catch (cause) {
      if (signal.aborted) return
      if (!workspace.value) clearTimeout(expiry)
      error.value = cause instanceof DriveError ? cause.message : 'Could not connect to Drive. Check your connection and try again.'
    } finally {
      if (!signal.aborted) connecting.value = false
    }
  }
  return { workspace, connecting, error, connect, cancel, disconnect }
}

export const driveSession = createDriveSession()
