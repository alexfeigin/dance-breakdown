import { drivePrefix } from './storageKeys'

/**
 * The Drive session remembered in this browser (see ADR 0002). The token is
 * kept only until it expires. The account hint outlives it so a reconnect can
 * skip the account chooser, and Disconnect forgets both.
 */
export interface RememberedGrant {
  token?: string
  expiresAt?: number
  account?: string
  hint?: string
}

const key = drivePrefix + 'session'
// Never restore a token that is about to expire mid-discovery.
const margin = 60_000

function read(): RememberedGrant {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}')
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function write(value: RememberedGrant) {
  // Unavailable storage only means the session is not remembered.
  try {
    if (value.hint || value.token) localStorage.setItem(key, JSON.stringify(value))
    else localStorage.removeItem(key)
  } catch { /* not remembered */ }
}

/** A token that is still usable, `'expired'` for one that is not, or nothing. */
export function rememberedToken(now = Date.now()) {
  const { token, expiresAt, account } = read()
  if (typeof token !== 'string' || typeof expiresAt !== 'number') return
  if (expiresAt - margin <= now) return 'expired'
  return { token, expiresAt, account }
}

/** The email of the last connected account, kept after expiry. */
export function rememberedHint() {
  const { hint } = read()
  return typeof hint === 'string' ? hint : undefined
}

export function rememberGrant(token: string, expiresAt: number, account: string, hint?: string) {
  write({ token, expiresAt, account, hint })
}

/** The grant ended. Keep only the account hint for a one-click reconnect. */
export function forgetToken() {
  write({ hint: rememberedHint() })
}

/** Disconnect: forget the account too. */
export function forgetSession() {
  write({})
}
