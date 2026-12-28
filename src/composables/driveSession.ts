import { ref, shallowRef, watch } from 'vue'
import { discoverWorkspace } from '../lib/drive/drive'
import { googleDrive } from '../lib/drive/driveClient'
import { GrantExpired } from '../lib/drive/driveErrors'
import { driveViewWriter, loadDriveView, wipeDriveViews } from '../lib/drive/driveViewCache'
import { authorize, prepareGoogle, SignInClosed } from '../lib/drive/googleAuth'
import { pickFiles, pickFolder } from '../lib/drive/googlePicker'
import { forgetSession, forgetToken, rememberedAccount, rememberedHint, rememberedSession, rememberedToken, rememberGrant, watchRemembered } from '../lib/drive/rememberedGrant'
import { untilAny } from '../lib/signals'
import { explain } from '../lib/userFacingError'
import { clearVideoCache } from '../lib/video/videoCache'
import { ask } from './confirmation'
import { driveWorkspace, type Workspace } from './driveWorkspace'

/** How long before a connection expires an ordinary action renews it. Saving then goes on without a gap. */
const renewEarly = 5 * 60_000

/**
 * The account this tab belongs to, while it has no connection. `view` is its library as last seen. Its
 * grant has ended, so everything that needs Drive rejects and nothing is written. It is missing until it
 * is read from this browser, or when there is nothing to read.
 */
export interface Lapsed { account: string; email?: string; view?: Workspace }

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
    lapsed.value = { ...current, view: driveWorkspace({ ...cached.listing, drive: googleDrive(() => '', signal), signal },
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
        pick: (attempt: AbortSignal, linkedIds?: readonly string[]) => pickFiles(current.token, untilAny(signal, attempt), linkedIds),
        pickFolder: (attempt: AbortSignal, parent: string) => pickFolder(current.token, untilAny(signal, attempt), parent),
      }
      const writer = (account: string) => driveViewWriter(account, () => !signal.aborted && active === controller)
      if (got.account) {
        // A restored grant shows this account's last view at once. Discovery
        // then revalidates it within the same grant, and a failure hides it.
        const cached = await loadDriveView(got.account)
        if (signal.aborted) return
        if (cached.listing?.account.permissionId === got.account) {
          show(driveWorkspace({ ...cached.listing, drive, signal }, { ...extra, accountSignal: accountSignal(got.account) }, cached, writer(got.account)))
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
        const next = driveWorkspace({ ...result, drive, signal }, { ...extra, accountSignal: accountSignal(account) }, { ...cached, listing: { path } }, writer(account))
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
