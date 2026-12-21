import { DriveError } from './drive'

interface Grant {
  access_token: string
  expires_in: number
  error?: string
}
interface OAuth {
  initTokenClient(config: {
    client_id: string
    scope: string
    include_granted_scopes: false
    callback: (grant: Grant) => void
    error_callback: () => void
  }): { requestAccessToken(options: { prompt: string }): void }
}
let loading: Promise<void> | undefined
function oauth() {
  return (window as Window & { google?: { accounts?: { oauth2?: OAuth } } }).google?.accounts?.oauth2
}

export function prepareGoogle() {
  if (!import.meta.env.VITE_DRIVE_CLIENT || oauth()) return
  loading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.onload = () => {
      if (oauth()) resolve()
      else reject(new DriveError('Google sign-in failed to load. Check browser settings and retry.'))
    }
    script.onerror = () => reject(new DriveError('Google sign-in is unavailable. Check your connection and retry.'))
    document.head.append(script)
  }).finally(() => { loading = undefined })
  return loading
}

export async function authorize(signal?: AbortSignal) {
  const client = import.meta.env.VITE_DRIVE_CLIENT
  if (!client) throw new DriveError('Google Drive is not configured on this site.')
  signal?.throwIfAborted()
  const provider = oauth()
  if (!provider) {
    // A network wait can consume the click's popup activation. Require another click.
    await prepareGoogle()
    throw new DriveError('Google sign-in is ready. Select Open from Google Drive again.')
  }
  return new Promise<Grant>((resolve, reject) => {
    const abort = () => reject(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    provider.initTokenClient({
      client_id: client,
      scope: 'https://www.googleapis.com/auth/drive.file',
      include_granted_scopes: false,
      callback: grant => {
        signal?.removeEventListener('abort', abort)
        if (grant.error || !grant.access_token) reject(new DriveError('Drive access was denied.'))
        else resolve(grant)
      },
      error_callback: () => {
        signal?.removeEventListener('abort', abort)
        reject(new DriveError('Google sign-in closed or was blocked. Allow pop-ups and retry.'))
      },
    }).requestAccessToken({ prompt: 'select_account' })
  })
}
