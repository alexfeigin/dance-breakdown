import { readFileSync } from 'node:fs'
import { expect, type BrowserContext, type Page, type Route } from '@playwright/test'
import { DriveError, FolderUnavailable, type DriveFile } from '../src/lib/drive'
import { readDocument } from '../src/lib/driveDocuments'
import { exportBreakdown } from '../src/lib/transfer'
import type { Breakdown } from '../src/lib/types'
import { FakeDrive } from '../src/lib/__tests__/fakeDrive'

interface Account {
  drive: FakeDrive; email: string; gate?: Promise<void>; answered: number
  /** Content that Drive has taken waits here for its answer. */
  saveGate?: Promise<void>; savesWaiting?: number
  /** Files that answer 404 unless the request carries this resource key. Drive's answers never include it. */
  requiredKeys?: Record<string, string>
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

/**
 * The Drive v3 endpoints the app uses, served from in-memory FakeDrives keyed by
 * access token. Hold an account's responses with `hold` to make them arrive late.
 */
export async function fakeDriveApi(target: Page | BrowserContext, accounts: Record<string, Account>) {
  await target.route('https://www.googleapis.com/upload/drive/v3/**', async route => {
    const request = route.request()
    const token = request.headers().authorization?.replace('Bearer ', '') ?? ''
    const { drive } = accounts[token]
    const metadata = request.postDataJSON()
    const id = metadata.id ?? new URL(request.url()).pathname.split('/').pop()
    const session = 'https://www.googleapis.com/session/' + id
    await target.route(session, async put => {
      const data = new Blob([new Uint8Array(put.request().postDataBuffer()!)], { type: put.request().headers()['content-type'] })
      const create = metadata.parents && { parent: metadata.parents[0], name: metadata.name }
      const file = await drive.upload({ id, create, rename: create ? undefined : metadata.name, data }, new AbortController().signal)
      const { saveGate } = accounts[token]
      if (!saveGate) return put.fulfill({ json: file })
      accounts[token].savesWaiting = (accounts[token].savesWaiting ?? 0) + 1
      await saveGate
      // The page may have given up on it.
      await put.fulfill({ json: file }).catch(() => {})
    }, { times: 1 })
    await route.fulfill({ status: 200, headers: { Location: session, 'Access-Control-Expose-Headers': 'Location' } })
  })
  const respond = async (route: Route) => {
    const request = route.request()
    const token = request.headers().authorization?.replace('Bearer ', '') ?? ''
    const account = accounts[token]
    if (!account) return route.fulfill({ status: 401, json: { error: { errors: [{ reason: 'authError' }] } } })
    await account.gate
    account.answered++
    const url = new URL(request.url())
    const path = url.pathname.replace('/drive/v3/', '')
    const { drive } = account
    const id = path.split('/')[1]
    const required = account.requiredKeys?.[id]
    if (required && request.headers()['x-goog-drive-resource-keys'] !== id + '/' + required) return route.fulfill({ status: 404, json: {} })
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
        const { name, parents } = request.postDataJSON()
        return route.fulfill({ json: await drive.createFolder(parents[0], name) })
      }
      if (path === 'files') {
        const q = url.searchParams.get('q') ?? ''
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
        await drive.changePermission(file, change, new AbortController().signal)
        return route.fulfill({ status: 204 })
      }
      if (path.startsWith('files/') && request.method() === 'PATCH') {
        const file = await drive.get(path.slice(6))
        const time = request.postDataJSON().viewedByMeTime
        if (time) {
          await drive.view(file, time, new AbortController().signal)
          return route.fulfill({ json: { id: file.id } })
        }
        const change = request.postDataJSON().trashed ? { trashed: true as const } : {
          addParents: url.searchParams.get('addParents')!, removeParents: url.searchParams.get('removeParents')!,
        }
        return route.fulfill({ json: await drive.update(file, change, new AbortController().signal) })
      }
      if (path.startsWith('files/')) return route.fulfill({ json: drive.withView(await drive.get(decodeURIComponent(path.slice(6)))) })
      return route.fulfill({ status: 400 })
    } catch (error) {
      if (error instanceof FolderUnavailable) return route.fulfill({ status: 404, json: {} })
      if (error instanceof DriveError) return route.fulfill({ status: 403, json: { error: { errors: [{ reason: 'forbidden' }] } } })
      throw error
    }
  }
  // A request the app aborted (a superseded attempt) can no longer be answered.
  await target.route('https://www.googleapis.com/drive/v3/**', route => respond(route).catch(() => {}))
}

export function account(permissionId: string, email: string, documents: string[] = []): Account {
  const drive = new FakeDrive(permissionId, 2)
  if (documents.length) {
    const root = drive.seedFolder('root', 'Dance Breakdown', true)
    const breakdowns = drive.seedFolder(root.id, 'Breakdowns', true)
    drive.seedFolder(root.id, 'Videos', true)
    for (const name of documents) drive.files.push({ id: permissionId + '-' + name, name, mimeType: 'application/json', parents: [breakdowns.id] })
  }
  return { drive, email, answered: 0 }
}

/** Google Picker, replaced after the page loads. Each window records its files and selects the next answer. */
export async function installFakePicker(page: Page, answers: Array<string[] | 'cancel'>, keys: Record<string, string> = {}) {
  await page.evaluate(({ answers, keys }) => {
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
            this.callback(answer === 'cancel' ? { action: 'cancel' } : { action: 'picked', docs: answer.map(id => ({ id, resourceKey: keys[id] })) })
          },
        }
      }
    }
    const target = window as unknown as { google: object; __pickerWindows: typeof windows }
    target.__pickerWindows = windows
    Object.assign(target.google, { picker: { PickerBuilder, DocsView, Feature: { MULTISELECT_ENABLED: 'multiple' } } })
  }, { answers, keys })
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

/** Drive takes every save, but its answers wait until released. `savesWaiting` counts them. */
export function holdSaves(target: Account) {
  let release!: () => void
  target.saveGate = new Promise(resolve => { release = resolve })
  return () => { target.saveGate = undefined; release() }
}

const { signal } = new AbortController()

/**
 * Someone with a Google account, whose Drive has the app's folders. The name is
 * also the token that signs them in: `connect(page, ana)`.
 */
export function person(name: string) {
  const me = account(name, name + '@example.test')
  const { drive } = me
  const workspace = drive.seedFolder('root', 'Dance Breakdown', true)
  const breakdowns = drive.seedFolder(workspace.id, 'Breakdowns', true)
  const videos = drive.seedFolder(workspace.id, 'Videos', true)
  return Object.assign(me, {
    name, breakdowns, videos,
    /** Puts a Breakdown in their Drive, or a newer version of it, as another device would. Its ID is `id`. */
    async save(id: string, plan: Breakdown, folder = breakdowns.id) {
      const data = new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' })
      const create = drive.contents.has(id) ? undefined : { parent: folder, name: plan.title + '.breakdown' }
      return drive.upload({ id, create, data }, signal)
    },
    /** Puts the six-second practice video in their Drive. */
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

/** Requests to Google fail until the returned function is called. The pages also hear that they are offline. */
export async function loseConnection(page: Page) {
  const context = page.context()
  const fail = (route: Route) => route.abort('internetdisconnected')
  await context.route('https://www.googleapis.com/**', fail)
  await context.setOffline(true)
  return async () => {
    await context.unroute('https://www.googleapis.com/**', fail)
    await context.setOffline(false)
  }
}

/** Saves from this one tab fail until the returned function is called. Its other requests are answered. */
export async function refuseSaves(page: Page) {
  const uploads = 'https://www.googleapis.com/upload/drive/v3/**'
  const fail = (route: Route) => route.abort('internetdisconnected')
  await page.route(uploads, fail)
  return () => page.unroute(uploads, fail)
}

export const expectSynced = (page: Page) => expect(page.getByText('Synced', { exact: true })).toBeVisible()
