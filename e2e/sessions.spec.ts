import { readFile } from 'node:fs/promises'
import type { BrowserContext, Page } from '@playwright/test'
import { driveKeyPrefix, expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold, installFakeSignIn } from './fakeGoogle'
import { makeBreakdown } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

// Disconnect and account switches reach the other open tabs of the browser (#23).

const signal = new AbortController().signal
async function dancer(id: string, title: string) {
  const target = account(id, id + '@example.test')
  const { drive } = target
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const folder = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  await drive.upload({ id: id + '-clip', create: { parent: videos.id, name: 'Clip.webm' },
    data: new Blob([await readFile('e2e/practice.webm')], { type: 'video/webm' }) }, signal)
  await drive.upload({ id: id + '-lesson', create: { parent: folder.id, name: title + '.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title, video: { kind: 'drive', id: id + '-clip' } })))], { type: 'application/json' }) }, signal)
  return target
}

const section = (page: Page) => page.locator('section.drive')
const tile = (page: Page, name: string) => section(page).getByRole('heading', { name, exact: true })
const popups = (page: Page) => page.evaluate(() =>
  (window as never as { __fakeSignIn: { requests: unknown[] } }).__fakeSignIn.requests.length)
async function choose(page: Page, action: 'Disconnect' | 'Switch account') {
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: action }).click()
}
async function expectDisconnected(page: Page) {
  await expect(section(page)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Google Drive', exact: true })).toBeEnabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText(/Routine|a@example/)).toHaveCount(0)
}
const drafts = (page: Page) => page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix + 'draft:')), driveKeyPrefix)
/** What is left in this browser of anyone's Drive. */
const remains = (page: Page) => page.evaluate(async prefix => {
  const views = await new Promise<number>((resolve, reject) => {
    const open = indexedDB.open('dance-breakdown-drive')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const count = open.result.transaction('views').objectStore('views').count()
      count.onsuccess = () => { open.result.close(); resolve(count.result) }
    }
  })
  const videos: string[] = []
  const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle('drive-videos', { create: true })
  for await (const name of (folder as unknown as { keys(): AsyncIterable<string> }).keys()) videos.push(name)
  return { views, videos: videos.length, session: localStorage.getItem(prefix + 'session') }
}, driveKeyPrefix)

/** The first tab, connected to A, and a way to open more. */
async function setup(page: Page, context: BrowserContext) {
  const accounts = { a: await dancer('a', 'Routine'), b: await dancer('b', 'Practice') }
  await fakeDriveApi(page, accounts)
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(tile(page, 'Routine')).toBeVisible()
  async function another(path = '', prepare?: (tab: Page) => Promise<unknown>) {
    const tab = await context.newPage()
    await installFakeSignIn(tab)
    await fakeDriveApi(tab, accounts)
    await prepare?.(tab)
    await tab.goto(path)
    return tab
  }
  return { accounts, another }
}
/** An edit in this tab that Drive doesn't take. */
async function editOffline(tab: Page) {
  await expect(tab.locator('video')).toBeVisible()
  await tab.getByRole('button', { name: 'Edit Breakdown' }).click()
  await tab.route('**/upload/drive/v3/**', route => route.abort('internetdisconnected'))
  await tab.getByLabel('Breakdown title').fill('Edited in A')
  await tab.getByLabel('Breakdown title').blur()
  await expect(tab.getByText(/Save unconfirmed/)).toBeVisible()
}

test('Disconnect in one tab empties the others, keeps their unsaved edits and leaves nothing else in the browser', async ({ page, context }) => {
  const { another } = await setup(page, context)
  const library = await another()
  await expect(tile(library, 'Routine')).toBeVisible()
  const open = await another('#/drive/a-lesson')
  await editOffline(open)
  expect((await remains(page)).videos).toBe(1)

  await choose(page, 'Disconnect')
  await expectDisconnected(page)
  await expectDisconnected(library)
  await expect(open.locator('video')).toHaveCount(0)
  await expect(open.getByLabel('Breakdown title')).toHaveCount(0)
  await expect(open.getByText('Edited in A')).toHaveCount(0)
  await expect.poll(() => remains(page)).toEqual({ views: 0, videos: 0, session: null })
  expect(await drafts(page)).toHaveLength(1)

  // The same account gets its edits back.
  await open.unroute('**/upload/drive/v3/**')
  await open.getByRole('button', { name: /Reconnect|Google Drive|Switch account/ }).first().click()
  await answerSignIn(open, { token: 'a', expiresIn: 3600 })
  await expect(open.getByRole('heading', { name: 'Edited in A' })).toBeVisible()
  await expect(open.getByText('Synced', { exact: true })).toBeVisible()
  expect(await drafts(page)).toEqual([])
})

test('Disconnect stops a transfer in another tab', async ({ page, context }) => {
  const { another } = await setup(page, context)
  const tab = await another()
  await expect(tile(tab, 'Routine')).toBeVisible()
  await tab.route('**/files/a-clip?*alt=media*', () => { /* never answered */ })
  const started = tab.waitForRequest(/a-clip\?.*alt=media/)
  await tile(tab, 'Routine').click()
  const request = await started
  const stopped = tab.waitForEvent('requestfailed', failed => failed === request)
  await choose(page, 'Disconnect')
  await stopped
  await expect(tab.getByRole('heading', { name: 'Routine' })).toHaveCount(0)
})

test('a switch in one tab shows the new account in the others, and unsaved edits stay with the old one', async ({ page, context }) => {
  const { accounts, another } = await setup(page, context)
  const library = await another()
  await expect(tile(library, 'Routine')).toBeVisible()
  const open = await another('#/drive/a-lesson')
  await editOffline(open)

  await choose(page, 'Switch account')
  await answerSignIn(page, { token: 'b', expiresIn: 3600 })
  for (const tab of [page, library]) {
    await expect(section(tab)).toContainText('b@example.test')
    await expect(tile(tab, 'Practice')).toBeVisible()
    await expect(tab.getByText(/Routine|a@example/)).toHaveCount(0)
    await expect(section(tab).getByRole('button', { name: 'Refresh', exact: true })).toBeEnabled()
  }
  expect(await popups(library)).toBe(0)
  await expect(open.locator('video')).toHaveCount(0)
  await expect(open.getByLabel('Breakdown title')).toHaveCount(0)
  await expect(open.getByText('Reconnect the original account to recover edits.')).toBeVisible()
  expect(await drafts(page)).toEqual([expect.stringContaining('["a","a-lesson"]')])

  // Going back to A in that tab saves the edits there, and the others follow again.
  await open.unroute('**/upload/drive/v3/**')
  await open.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(open, { token: 'a', expiresIn: 3600 })
  await expect(open.getByText('Synced', { exact: true })).toBeVisible()
  await expect(open.getByRole('heading', { name: 'Edited in A' })).toBeVisible()
  for (const tab of [page, library]) {
    await expect(section(tab)).toContainText('a@example.test')
    await expect(tab.getByText(/Practice|b@example/)).toHaveCount(0)
  }
  expect(await accounts.a.drive.contents.get('a-lesson')!.text()).toContain('Edited in A')
  expect([...accounts.b.drive.contents.values()]).toHaveLength(2)
  expect(await accounts.b.drive.contents.get('b-lesson')!.text()).not.toContain('Edited in A')
})

test('a tab that is still connecting can’t bring back a session that another tab disconnected', async ({ page, context }) => {
  const { accounts, another } = await setup(page, context)
  const tab = await another()
  await expect(tile(tab, 'Routine')).toBeVisible()
  const release = hold(accounts.b)
  await choose(tab, 'Switch account')
  await answerSignIn(tab, { token: 'b', expiresIn: 3600 })
  await expect(tab.getByRole('button', { name: 'Cancel connection' })).toBeVisible()
  await choose(page, 'Disconnect')
  await expectDisconnected(tab)
  release()
  // Another round trip, so that a late answer would have been applied.
  await tab.evaluate(() => fetch(location.href))
  await expectDisconnected(tab)
  await expectDisconnected(page)
  await expect.poll(() => remains(tab)).toEqual({ views: 0, videos: 0, session: null })
  await tab.reload()
  await expectDisconnected(tab)
})

test('a tab that was playing a video clears it when it hears of the Disconnect, although the first tab could not', async ({ page, context }) => {
  const { another } = await setup(page, context)
  // Browser events wait in this tab until the test lets them through.
  const tab = await another('#/drive/a-lesson', tab => tab.addInitScript(() => {
    const waiting: StorageEvent[] = []
    let open = false
    window.addEventListener('storage', event => {
      if (open) return
      event.stopImmediatePropagation()
      waiting.push(event)
    })
    Object.assign(window, { __hear: () => {
      open = true
      for (const { key, newValue } of waiting) window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
    } })
  }))
  await expect(tab.locator('video')).toBeVisible()
  await choose(page, 'Disconnect')
  await expectDisconnected(page)
  await expect.poll(() => remains(page)).toEqual({ views: 0, videos: 1, session: null })
  await tab.evaluate(() => (window as never as { __hear(): void }).__hear())
  await expect(tab.locator('video')).toHaveCount(0)
  await expect.poll(() => remains(page)).toEqual({ views: 0, videos: 0, session: null })
})

test('after Disconnect, a new sign-in survives the page returning from Google’s window', async ({ page, context }) => {
  await setup(page, context)
  await choose(page, 'Disconnect')
  await expectDisconnected(page)
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await answerSignIn(page, { token: 'b', expiresIn: 3600 })
  await expect(tile(page, 'Practice')).toBeVisible()
})

for (const action of ['Disconnect', 'Switch account'] as const) {
  test('edits that the browser could not store say so after ' + action + ' in another tab, and are saved after signing in again', async ({ page, context }) => {
    const { accounts, another } = await setup(page, context)
    const open = await another('#/drive/a-lesson')
    await open.evaluate(() => {
      const { setItem } = Storage.prototype
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key.includes('drive:draft:')) throw new DOMException('Full', 'QuotaExceededError')
        setItem.call(this, key, value)
      }
    })
    await editOffline(open)
    await expect(open.getByText(/Draft storage failed/)).toBeVisible()
    await choose(page, action)
    if (action === 'Switch account') await answerSignIn(page, { token: 'b', expiresIn: 3600 })

    await expect(open.getByText('Your unsaved edits are only in this tab. Keep it open and reconnect the original account.')).toBeVisible()
    await expect(open.getByLabel('Breakdown title')).toHaveCount(0)
    expect(await drafts(page)).toEqual([])

    await open.unroute('**/upload/drive/v3/**')
    await open.getByRole('button', { name: 'Switch account' }).click()
    await answerSignIn(open, { token: 'a', expiresIn: 3600 })
    await expect(open.getByRole('heading', { name: 'Edited in A' })).toBeVisible()
    await expect.poll(async () => accounts.a.drive.contents.get('a-lesson')!.text()).toContain('Edited in A')
  })
}
