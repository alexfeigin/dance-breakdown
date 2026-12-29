import { readFileSync } from 'node:fs'
import { expect, type BrowserContext, type Page, type Route } from '@playwright/test'
import type { DriveFile } from '../src/lib/drive/drive'
import { AlreadyCreated, DriveError, FileUnavailable } from '../src/lib/drive/driveErrors'
import { readDocument } from '../src/lib/drive/driveDocuments'
import { exportBreakdown } from '../src/lib/breakdown/transfer'
import type { Breakdown } from '../src/lib/breakdown/types'
import { FakeDrive } from '../src/lib/__tests__/fakeDrive'

interface Account {
  drive: FakeDrive; email: string; gate?: Promise<void>
  /** Decides what becomes of an upload. See `interrupt`. */
  receive?: (name: string, arrive: () => Promise<unknown>) => Promise<boolean>
  /** The name of every file sent, in order. */
  sent: string[]
}

/**
 * Google Identity Services, replaced before the app loads. Each sign-in request
 * waits in the page until the test grants, cancels or fails it.
 */
export async function installFakeSignIn(target: Page | BrowserContext) {
  await target.addInitScript(() => {
    type Config = { callback: (grant: object) => void; error_callback: () => void }
    const state = { requests: [] as Config[] }
    Object.assign(window, {
      __fakeSignIn: state,
      google: { accounts: { oauth2: {
        initTokenClient: (config: Config) => ({ requestAccessToken: () => { state.requests.push(config) } }),
      } } },
    })
  })
}

type Outcome = { token: string; expiresIn: number } | 'denied' | 'closed'

/** Answer the newest open sign-in popup. Waits until the app has opened one. */
export async function answerSignIn(page: Page, outcome: Outcome) {
  await page.waitForFunction(() => (window as never as { __fakeSignIn: { requests: unknown[] } }).__fakeSignIn.requests.length > 0)
  await page.evaluate(outcome => {
    const config = (window as never as { __fakeSignIn: { requests: Array<{ callback(g: object): void; error_callback(): void }> } })
      .__fakeSignIn.requests.pop()!
    if (outcome === 'closed') config.error_callback()
    else if (outcome === 'denied') config.callback({ error: 'access_denied' })
    else config.callback({ access_token: outcome.token, expires_in: outcome.expiresIn })
  }, outcome)
}

/** How many of Google's sign-in windows the app has open. */
export const signInWindows = (page: Page) => page.evaluate(() => (window as never as { __fakeSignIn: { requests: unknown[] } }).__fakeSignIn.requests.length)

/**
 * The Drive v3 endpoints the app uses, served from in-memory FakeDrives keyed by
 * access token. Hold an account's responses with `hold` to make them arrive late.
 */
async function fakeDriveApi(target: Page | BrowserContext, accounts: Record<string, Account>) {
  await target.route('https://www.googleapis.com/upload/drive/v3/**', async route => {
    const request = route.request()
    const token = request.headers().authorization?.replace('Bearer ', '') ?? ''
    const account = accounts[token]
    const { drive } = account
    const metadata = request.postDataJSON()
    const id = metadata.id ?? new URL(request.url()).pathname.split('/').pop()
    const session = 'https://www.googleapis.com/session/' + id
    await target.route(session, async put => {
      const data = new Blob([new Uint8Array(put.request().postDataBuffer()!)], { type: put.request().headers()['content-type'] })
      const create = metadata.parents && { parent: metadata.parents[0], name: metadata.name }
      const upload = () => drive.upload({ id, create, rename: create ? undefined : metadata.name, data }, new AbortController().signal)
      account.sent.push(metadata.name ?? drive.files.find(file => file.id === id)?.name)
      if (await account.receive?.(metadata.name, upload)) return
      // The page can be gone by now.
      await upload().then(file => put.fulfill({ json: file }), error => refuse(put, error)).catch(() => {})
    }, { times: 1 })
    // The app tries again by itself, so a test can close a tab in the middle of this.
    await route.fulfill({ status: 200, headers: { Location: session, 'Access-Control-Expose-Headers': 'Location' } }).catch(() => {})
  })
  const refuse = (route: Route, error: unknown) => {
    if (error instanceof FileUnavailable) return route.fulfill({ status: 404, json: {} })
    if (error instanceof AlreadyCreated) return route.fulfill({ status: 409, json: {} })
    if (error instanceof DriveError) return route.fulfill({ status: 403, json: { error: { errors: [{ reason: 'forbidden' }] } } })
    throw error
  }
  const respond = async (route: Route) => {
    const request = route.request()
    const token = request.headers().authorization?.replace('Bearer ', '') ?? ''
    const account = accounts[token]
    if (!account) return route.fulfill({ status: 401, json: { error: { errors: [{ reason: 'authError' }] } } })
    await account.gate
    const url = new URL(request.url())
    const path = url.pathname.replace('/drive/v3/', '')
    const { drive } = account
    try {
      if (path === 'files/generateIds') return route.fulfill({ json: { ids: [await drive.reserve()] } })
      if (url.searchParams.get('alt') === 'media') {
        const data = await drive.download({ id: path.slice(6) }, new AbortController().signal)
        return route.fulfill({ body: Buffer.from(await data.arrayBuffer()), contentType: data.type })
      }
      if (path === 'about') {
        return route.fulfill({ json: { user: { permissionId: drive.permissionId, emailAddress: account.email } } })
      }
      const copied = /^files\/([^/]+)\/copy$/.exec(path)
      if (copied) {
        const { id, name, parents } = request.postDataJSON()
        return route.fulfill({ json: await drive.copy({ id: copied[1] }, { id, name, parent: parents[0] }, new AbortController().signal) })
      }
      if (path === 'files' && request.method() === 'POST') {
        const { id, name, parents } = request.postDataJSON()
        return route.fulfill({ json: await drive.createFolder(parents[0], name, undefined, id) })
      }
      if (path === 'files') {
        const q = url.searchParams.get('q') ?? ''
        if (q === 'trashed=true') return route.fulfill({ json: drive.trashPage(url.searchParams.get('pageToken') ?? undefined) })
        if (q.includes("not 'me' in owners")) return route.fulfill({ json: await drive.listShared(url.searchParams.get('pageToken') ?? undefined) })
        if (url.searchParams.get('orderBy')?.startsWith('viewedByMeTime')) {
          return route.fulfill({ json: await drive.listViewed(url.searchParams.get('pageToken') ?? undefined) })
        }
        const parent = /'([^']+)' in parents/.exec(q)![1]
        return route.fulfill({ json: await drive.list(parent, url.searchParams.get('pageToken') ?? undefined) })
      }
      const permissions = /^files\/([^/]+)\/permissions(?:\/([^/]+))?$/.exec(path)
      if (permissions) {
        const file = await drive.get(permissions[1])
        if (request.method() === 'GET') return route.fulfill({ json: { permissions: await drive.permissions(file) } })
        const change = permissions[2]
          ? { id: permissions[2], role: request.method() === 'PATCH' ? request.postDataJSON().role : undefined }
          : { create: request.postDataJSON() }
        const id = await drive.changePermission(file, change, new AbortController().signal)
        return route.fulfill(id ? { json: { id } } : { status: 204 })
      }
      if (path.startsWith('files/') && request.method() === 'PATCH') {
        const file = await drive.get(path.slice(6))
        const time = request.postDataJSON().viewedByMeTime
        if (time) {
          await drive.view(file, time, new AbortController().signal)
          return route.fulfill({ json: { id: file.id } })
        }
        const { trashed, appProperties } = request.postDataJSON()
        const parents = { addParents: url.searchParams.get('addParents')!, removeParents: url.searchParams.get('removeParents')! }
        const change = trashed ? { trashed: true as const } : trashed === false ? { trashed: false as const, ...parents } : parents
        const updated = await drive.update(file, change, new AbortController().signal)
        // Only what the app sent.
        if (trashed !== undefined) updated.appProperties = appProperties
        return route.fulfill({ json: updated })
      }
      if (path.startsWith('files/') && request.method() === 'DELETE') {
        await drive.deleteForever({ id: path.slice(6) }, new AbortController().signal)
        return route.fulfill({ status: 204 })
      }
      if (path.startsWith('files/')) return route.fulfill({ json: drive.withView(await drive.get(decodeURIComponent(path.slice(6)))) })
      return route.fulfill({ status: 400 })
    } catch (error) {
      return refuse(route, error)
    }
  }
  // A request the app aborted (a superseded attempt) can no longer be answered.
  await target.route('https://www.googleapis.com/drive/v3/**', route => respond(route).catch(() => {}))
}

/** Google Picker, replaced after the page loads. Each window records its files and selects the next answer. */
export async function installFakePicker(page: Page, answers: Array<string[] | 'cancel'>) {
  await page.evaluate(answers => {
    const windows: Array<{ ids: string[]; multiple: boolean; parent?: string }> = []
    class DocsView {
      ids = ''
      setFileIds(ids: string) { this.ids = ids; return this }
      setIncludeFolders() { return this }
      setSelectFolderEnabled() { return this }
      setMimeTypes() { return this }
      parent?: string
      setParent(id: string) { this.parent = id; return this }
    }
    class PickerBuilder {
      view!: DocsView
      multiple = false
      callback!: (answer: object) => void
      setOAuthToken() { return this }
      setDeveloperKey() { return this }
      setAppId() { return this }
      enableFeature() { this.multiple = true; return this }
      addView(view: DocsView) { this.view = view; return this }
      setCallback(fn: (answer: object) => void) { this.callback = fn; return this }
      build() {
        return {
          dispose() {},
          setVisible: () => {
            windows.push({ ids: this.view.ids.split(',').filter(Boolean), multiple: this.multiple, parent: this.view.parent })
            const answer = answers.shift() ?? 'cancel'
            this.callback(answer === 'cancel' ? { action: 'cancel' } : { action: 'picked', docs: answer.map(id => ({ id })) })
          },
        }
      }
    }
    const target = window as unknown as { google: object; __pickerWindows: typeof windows }
    target.__pickerWindows = windows
    Object.assign(target.google, { picker: { PickerBuilder, DocsView, Feature: { MULTISELECT_ENABLED: 'multiple' } } })
  }, answers)
}
export function pickerWindows(page: Page) {
  return page.evaluate(() => (window as unknown as { __pickerWindows: Array<{ ids: string[]; multiple: boolean; parent?: string }> }).__pickerWindows)
}

/** Delay an account's Drive responses until the returned function is called. */
export function hold(target: Account) {
  let release!: () => void
  target.gate = new Promise(resolve => { release = resolve })
  return () => { target.gate = undefined; release() }
}

/**
 * The next upload of a file with this name gets no answer. Resolves when it was sent. `arrives`: Drive has the
 * file, and only the answer is lost.
 */
export function interrupt(target: Account, name: string, arrives: boolean) {
  return new Promise<void>(resolve => {
    target.receive = async (sent, arrive) => {
      if (sent !== name) return false
      target.receive = undefined
      if (arrives) await arrive()
      resolve()
      return true
    }
  })
}

const { signal } = new AbortController()

/**
 * Someone with a Google account, whose Drive has the app's folders. The name is
 * also the token that signs them in: `connect(page, ana)`.
 */
export function person(name: string) {
  const drive = new FakeDrive(name, 2)
  const me: Account = { drive, email: name + '@example.test', sent: [] }
  const workspace = drive.seedFolder('root', 'Dance Breakdown', true)
  const breakdowns = drive.seedFolder(workspace.id, 'Breakdowns', true)
  const videos = drive.seedFolder(workspace.id, 'Videos', true)
  return Object.assign(me, {
    name, breakdowns, videos,
    /** Puts a Breakdown in their Drive, or a newer version of it, as another device would. Its ID is `id`. */
    async save(id: string, breakdown: Breakdown, folder = breakdowns.id) {
      const data = new Blob([JSON.stringify(exportBreakdown(breakdown))], { type: 'application/json' })
      const create = drive.contents.has(id) ? undefined : { parent: folder, name: breakdown.title + '.breakdown' }
      return drive.upload({ id, create, data }, signal)
    },
    /** Puts exactly these bytes there, as an earlier version of the app did. */
    putDocument: (id: string, name: string, text: string) =>
      drive.upload({ id, create: { parent: breakdowns.id, name }, data: new Blob([text], { type: 'application/json' }) }, signal),
    bytes: (id: string) => drive.contents.get(id)!.text(),
    /** Puts the six-second practice Video in their Drive. */
    saveVideo: (id: string, folder = videos.id) => drive.upload({
      id, create: { parent: folder, name: id + '.webm' },
      data: new Blob([new Uint8Array(readFileSync('e2e/practice.webm'))], { type: 'video/webm' }),
    }, signal),
    file: (id: string) => drive.files.find(file => file.id === id)!,
    /** What Drive has of a Breakdown now. */
    saved: async (id: string) => readDocument(await drive.contents.get(id)!.text()),
    /** The names in their Breakdowns folder. */
    names: () => drive.files.filter(file => file.parents?.includes(breakdowns.id) && !file.trashed).map(file => file.name),
  })
}
export type Person = ReturnType<typeof person>

/** What Drive lets someone do with a file that another person shared with them. */
export const reader: Partial<DriveFile> = { ownedByMe: false, shared: true, parents: undefined, capabilities: { canCopy: true, canDownload: true } }
export const editor: Partial<DriveFile> = { ...reader, capabilities: { ...reader.capabilities, canEdit: true, canShare: true } }

/** Signs in with Google's window, from the library or from a Breakdown's page. */
export async function connect(page: Page, { name }: Person, expiresIn = 3600) {
  const button = page.getByRole('button', { name: /^(Google Drive|Reconnect|Switch account)$/ })
  await button.click()
  await answerSignIn(page, { token: name, expiresIn })
  await expect(button.or(page.getByText('Connecting…'))).toHaveCount(0)
}

/** Serves these people's Drives to every tab of the page's browser. */
export const useDrive = (page: Page, ...people: Person[]) =>
  fakeDriveApi(page.context(), Object.fromEntries(people.map(me => [me.name, me])))

/**
 * Fails requests until the returned function is called. The route stays: a request that is held while Playwright removes
 * one can reach the real Google, whose 401 looks like an expiry.
 */
async function failRequests(target: Page | BrowserContext, url: string, failed = () => {}) {
  let failing = true
  await target.route(url, route => {
    if (!failing) return route.fallback()
    failed()
    return route.abort('internetdisconnected')
  })
  return () => { failing = false }
}

/** Requests to Google fail until the returned function is called. The pages also hear that they are offline. */
export async function loseConnection(page: Page) {
  const context = page.context()
  const allow = await failRequests(context, 'https://www.googleapis.com/**')
  await context.setOffline(true)
  return async () => {
    allow()
    await context.setOffline(false)
  }
}

/** Saves from this one tab, or from all of them, fail until the returned function is called. Other requests are answered. */
export const refuseSaves = (target: Page | BrowserContext, refused?: () => void) =>
  failRequests(target, 'https://www.googleapis.com/upload/drive/v3/**', refused)

export const expectSynced = (page: Page) => expect(page.getByText('Synced', { exact: true })).toBeVisible()
