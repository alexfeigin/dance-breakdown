import { drivePrefix } from './storageKeys'

/**
 * The Drive session remembered in this browser (see ADR 0002). The token is
 * kept only until it expires. The account and its hint outlive it, so the account's
 * remembered view stays and a reconnect can skip the account chooser.
 * Disconnect forgets everything.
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
    if (value.hint || value.token || value.account) localStorage.setItem(key, JSON.stringify(value))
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

/** The ID of the last connected account, kept after expiry. */
export function rememberedAccount() {
  const { account } = read()
  return typeof account === 'string' ? account : undefined
}

export function rememberGrant(token: string, expiresAt: number, account: string, hint?: string) {
  write({ token, expiresAt, account, hint })
}

/**
 * The grant ended. Keep the account and its hint, for its remembered view and a one-click reconnect.
 * A different token is another tab's newer connection, which goes on.
 */
export function forgetToken(ended?: string) {
  if (ended && read().token !== ended) return
  write({ account: rememberedAccount(), hint: rememberedHint() })
}

/** Disconnect: forget the account too. */
export function forgetSession() {
  write({})
}
