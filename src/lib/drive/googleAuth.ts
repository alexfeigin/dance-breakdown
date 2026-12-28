import { UserFacingError } from '../userFacingError'

/** Google's window was closed or never opened. Nothing went wrong with the account or the connection. */
export class SignInClosed extends UserFacingError {}

interface TokenResponse {
  access_token: string
  expires_in: number
  error?: string
}
interface OAuth {
  initTokenClient(config: {
    client_id: string
    scope: string
    include_granted_scopes: false
    login_hint?: string
    callback: (grant: TokenResponse) => void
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
    const failed = () => {
      script.remove()
      reject(new UserFacingError('Google sign-in failed to load. Check your connection and browser settings.'))
    }
    script.onload = () => oauth() ? resolve() : failed()
    script.onerror = failed
    document.head.append(script)
  }).finally(() => { loading = undefined })
  return loading
}

/**
 * Opens Google's popup inside the click. With a remembered account hint, Google
 * can reconnect that account without showing the chooser.
 */
export async function authorize(signal?: AbortSignal, hint?: string) {
  const client = import.meta.env.VITE_DRIVE_CLIENT
  if (!client) throw new UserFacingError('Google Drive is not configured on this site.')
  signal?.throwIfAborted()
  const provider = oauth()
  if (!provider) {
    // A network wait can consume the click's popup activation. Require another click.
    await prepareGoogle()
    return null
  }
  return new Promise<TokenResponse>((resolve, reject) => {
    const abort = () => reject(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    provider.initTokenClient({
      client_id: client,
      scope: 'https://www.googleapis.com/auth/drive.file',
      include_granted_scopes: false,
      ...(hint && { login_hint: hint }),
      callback: grant => {
        signal?.removeEventListener('abort', abort)
        if (grant.error || !grant.access_token) reject(new UserFacingError('Drive access was denied.'))
        else resolve(grant)
      },
      error_callback: () => {
        signal?.removeEventListener('abort', abort)
        reject(new SignInClosed('Google sign-in closed or was blocked. Allow pop-ups and retry.'))
      },
    }).requestAccessToken({ prompt: hint ? '' : 'select_account' })
  })
}
