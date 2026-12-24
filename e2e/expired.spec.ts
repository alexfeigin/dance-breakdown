import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi } from './fakeGoogle'
import { makeBreakdown } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

// Google's sign-in lasts about an hour. What is on screen stays, with one click back (#37).

const signal = new AbortController().signal
async function dancer(id: string, title: string) {
  const target = account(id, id + '@example.test')
  const { drive } = target
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  const add = (title: string, parent: string) => drive.upload({ id: id + '-' + title.replaceAll(' ', '-'), create: { parent, name: title + '.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title })))], { type: 'application/json' }) }, signal)
  await add(title, docs.id)
  const workshop = drive.seedFolder(docs.id, 'Workshop', true)
  await add(title + ' class', workshop.id)
  drive.seedFolder(docs.id, 'Unvisited', true)
  Object.assign(await add(title + ' shared', 'elsewhere'), { ownedByMe: false, parents: undefined, capabilities: { canDownload: true } })
  await drive.upload({ id: id + '-clip', create: { parent: videos.id, name: 'Clip.webm' }, data: new Blob(['clip'], { type: 'video/webm' }) }, signal)
  return target
}

const section = (page: Page) => page.locator('section.drive')
const cards = (page: Page) => section(page).locator('.card-link h2')
const tile = (page: Page, name: string) => section(page).getByRole('heading', { name, exact: true })
const reconnect = (page: Page) => page.getByRole('button', { name: 'Reconnect', exact: true })
const button = (page: Page, name: string) => section(page).getByRole('button', { name, exact: true })
const popups = (page: Page) => page.evaluate(() =>
  (window as never as { __fakeSignIn: { requests: unknown[] } }).__fakeSignIn.requests.length)
const minute = 60

async function start(page: Page, expiresIn = 2 * minute) {
  await page.clock.install()
  const a = await dancer('a', 'Routine')
  const b = await dancer('b', 'Practice')
  const accounts: Record<string, typeof a> = { a, b }
  await fakeDriveApi(page, accounts)
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'a', expiresIn })
  await expect(cards(page)).toHaveText(['Routine', 'Routine shared'])
  await expect(section(page).getByText('Loading preview…')).toHaveCount(0)
  return accounts
}
const expire = (page: Page) => page.clock.fastForward('02:01')

async function expectLapsed(page: Page, titles: string[]) {
  await expect(reconnect(page)).toBeEnabled()
  await expect(section(page)).toContainText('a@example.test')
  await expect(cards(page)).toHaveText(titles)
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText(/expired/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Google Drive', exact: true })).toHaveCount(0)
}

test('an expiry changes nothing on screen except Reconnect, through two refreshes, and asks Drive for nothing', async ({ page }) => {
  await start(page)
  const before = await tile(page, 'Routine').boundingBox()
  await expire(page)
  await expectLapsed(page, ['Routine', 'Routine shared'])
  expect(await tile(page, 'Routine').boundingBox()).toEqual(before)

  const requests: string[] = []
  page.on('request', request => { if (request.url().includes('googleapis')) requests.push(request.url()) })
  for (let refresh = 0; refresh < 2; refresh++) {
    await page.reload()
    await expectLapsed(page, ['Routine', 'Routine shared'])
    await expect(section(page).getByText(/Loading|unavailable/)).toHaveCount(0)
  }
  expect(requests).toEqual([])
  expect(await popups(page)).toBe(0)

  await reconnect(page).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(reconnect(page)).toHaveCount(0)
  await expect(cards(page)).toHaveText(['Routine', 'Routine shared'])
})

test('what needs Drive is unavailable without a connection, and visited folders still open', async ({ page }) => {
  await start(page)
  await button(page, 'Workshop').click()
  await expect(cards(page)).toHaveText(['Routine class'])
  await expire(page)
  await expectLapsed(page, ['Routine class'])
  for (const name of ['Open another Breakdown', 'New folder', 'Refresh']) await expect(button(page, name)).toBeDisabled()
  // Videos was never opened, so there is nothing to show.
  await expect(button(page, 'Videos')).toBeDisabled()

  const trail = page.getByRole('navigation', { name: 'Drive folders' })
  await trail.getByRole('button', { name: 'Breakdowns' }).click()
  await expect(cards(page)).toHaveText(['Routine', 'Routine shared'])
  await expect(button(page, 'Unvisited')).toBeDisabled()
  await page.getByLabel('Actions for Routine.breakdown').click()
  await expect(page.getByText('Reconnect to use these.')).toBeVisible()
  for (const name of ['Open', 'Duplicate', 'Share', 'Move to folder', 'Delete']) await expect(button(page, name)).toBeDisabled()
  await page.keyboard.press('Escape')

  // Reconnecting stays in the folder on screen.
  await button(page, 'Workshop').click()
  await expect(cards(page)).toHaveText(['Routine class'])
  await reconnect(page).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(button(page, 'Refresh')).toBeEnabled()
  await expect(cards(page)).toHaveText(['Routine class'])
})

for (const [name, path] of [['Routine', '#/drive/a-Routine'], ['Routine shared', '#/drive/a-Routine-shared?from=shared']] as const) {
  test('clicking the tile “' + name + '” reconnects and then opens it, also after a refresh', async ({ page }) => {
    await start(page)
    await expire(page)
    await page.reload()
    await tile(page, name).click()
    // Google's window opens from the click itself, and the tile stays until it is answered.
    expect(await popups(page)).toBe(1)
    await expect(tile(page, name)).toBeVisible()
    await expect(section(page).getByText('Opening…')).toBeVisible()
    await answerSignIn(page, { token: 'a', expiresIn: 3600 })
    // The shared one is view only.
    if (name === 'Routine') await expect(page.getByLabel('Breakdown title')).toHaveValue(name)
    else await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible()
    await expect.poll(() => new URL(page.url()).hash).toBe(path)
    await page.goBack()
    await expect(cards(page)).toHaveText(['Routine', 'Routine shared'])
  })
}

test('reconnecting from a tile never moves the tiles, whatever happens to Google’s window', async ({ page }) => {
  await start(page)
  await expire(page)
  await expectLapsed(page, ['Routine', 'Routine shared'])
  const place = () => tile(page, 'Routine').boundingBox()
  const before = await place()
  const notice = page.locator('.notice')
  await tile(page, 'Routine').click()
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeVisible()
  expect(await place()).toEqual(before)
  await answerSignIn(page, 'closed')
  await expect(notice).toBeInViewport()
  expect(await place()).toEqual(before)
  await notice.getByRole('button', { name: 'Dismiss' }).click()
  await expect(notice).toHaveCount(0)
  expect(await place()).toEqual(before)

  // A real failure shows in the same place, and so does switching accounts.
  await page.route('**/drive/v3/about**', route => route.abort(), { times: 1 })
  await tile(page, 'Routine').click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(notice.getByRole('alert')).toContainText('Check your connection')
  expect(await place()).toEqual(before)
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeVisible()
  await expect(notice).toHaveCount(0)
  expect(await place()).toEqual(before)
})

test('an item clicked in Recent shows that it is opening', async ({ page }) => {
  await start(page)
  await tile(page, 'Routine').click()
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible()
  await page.getByText('All Breakdowns').click()
  await page.getByRole('button', { name: 'Recent on Drive' }).click()
  await expire(page)
  const item = page.locator('.recents a')
  await item.click()
  await expect(item).toHaveAttribute('aria-busy', 'true')
  await expect(item).toContainText('Opening…')
  await answerSignIn(page, 'closed')
  await expect(item).toHaveAttribute('aria-busy', 'false')
  await item.click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Routine')
  await expect.poll(() => new URL(page.url()).hash).toBe('#/drive/a-Routine?from=recent')
})

test('closing Google’s window or cancelling keeps the tile, says what to do and opens nothing', async ({ page }) => {
  await start(page)
  await expire(page)
  await tile(page, 'Routine').click()
  await answerSignIn(page, 'closed')
  await expect(page.locator('.notice > [role="status"]')).toHaveText('Google sign-in closed or was blocked. Allow pop-ups and retry.')
  await expect(page.locator('.notice')).toBeInViewport()
  await expectLapsed(page, ['Routine', 'Routine shared'])

  await tile(page, 'Routine').click()
  await expect(page.locator('.notice > [role="status"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await expectLapsed(page, ['Routine', 'Routine shared'])

  // A plain Reconnect afterwards has forgotten the tile.
  await reconnect(page).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(button(page, 'Refresh')).toBeEnabled()
  expect(new URL(page.url()).hash).toBe('#/')
})

test('of two tiles clicked in a row, only the last one opens', async ({ page }) => {
  await start(page)
  await expire(page)
  await tile(page, 'Routine shared').click()
  await tile(page, 'Routine').click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible()
  await expect.poll(() => new URL(page.url()).hash).toBe('#/drive/a-Routine')
})

test('leaving the page while Google’s window is open stays there', async ({ page }) => {
  await start(page)
  await expire(page)
  await tile(page, 'Routine').click()
  await page.getByRole('link', { name: 'Library' }).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await expect(button(page, 'Refresh')).toBeEnabled()
  expect(new URL(page.url()).hash).toBe('#/')
})

test('a different account gets its own library: nothing of the first one opens or stays', async ({ page }) => {
  await start(page)
  await button(page, 'Workshop').click()
  await expect(cards(page)).toHaveText(['Routine class'])
  await expire(page)
  await tile(page, 'Routine class').click()
  await answerSignIn(page, { token: 'b', expiresIn: 2 * minute })
  await expect(cards(page)).toHaveText(['Practice', 'Practice shared'])
  await expect(section(page)).toContainText('b@example.test')
  await expect(page.getByText(/Routine|a@example/)).toHaveCount(0)
  expect(new URL(page.url()).hash).toBe('#/')

  // After B expires too, a refresh shows B's tiles only.
  await expire(page)
  await page.reload()
  await expect(cards(page)).toHaveText(['Practice', 'Practice shared'])
  await expect(page.getByText(/Routine|a@example/)).toHaveCount(0)
})

test('Disconnect without a connection forgets the tiles and the account', async ({ page }) => {
  await start(page)
  await expire(page)
  await page.getByLabel('Drive account').click()
  await expect(page.getByText('Not connected')).toBeVisible()
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(section(page)).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Google Drive', exact: true })).toBeEnabled()
  await expect(section(page)).toHaveCount(0)
  await expect(page.getByText(/Routine|a@example/)).toHaveCount(0)
})

test('without the browser’s copy of the tiles, a refresh keeps the connection and, after expiry, offers Reconnect', async ({ page }) => {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name: string, version?: number) {
      if (name === 'dance-breakdown-drive') throw new DOMException('Blocked by the test', 'UnknownError')
      return open.call(this, name, version)
    }
  })
  await start(page)
  await page.reload()
  await expect(cards(page)).toHaveText(['Routine', 'Routine shared'])
  await expire(page)
  await expectLapsed(page, ['Routine', 'Routine shared'])
  await page.reload()
  await expectLapsed(page, [])
  await reconnect(page).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(cards(page)).toHaveText(['Routine', 'Routine shared'])
})

test('an open Breakdown offers Reconnect and brings back its unsaved edits, also after a refresh', async ({ page }) => {
  for (const refresh of [false, true]) {
    if (!refresh) await start(page)
    else await page.goto('')
    await tile(page, refresh ? 'First edit' : 'Routine').click()
    const title = refresh ? 'Second edit' : 'First edit'
    // Drive takes no saves, so the edit is still unsaved when the connection ends.
    await page.route('**/upload/drive/v3/**', route => route.abort())
    await page.getByLabel('Breakdown title').fill(title)
    await page.getByLabel('Breakdown title').blur()
    await expect(page.getByText('Unsaved edits')).toBeVisible()
    await page.clock.fastForward('01:00:01')
    await expect(page.getByText('Your unsaved edits are kept in this browser.')).toBeVisible()
    await expect(page.getByText('a@example.test')).toBeVisible()
    if (refresh) {
      await page.reload()
      await expect(page.getByText('Your unsaved edits are kept in this browser.')).toBeVisible()
      await expect(page.getByText('Reconnect to open this Breakdown.')).toHaveCount(0)
    }
    await page.unroute('**/upload/drive/v3/**')
    await reconnect(page).click()
    await answerSignIn(page, { token: 'a', expiresIn: 3600 })
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  }
})

test('a token that Google rejects during a save keeps the edit, and Reconnect saves it', async ({ page }) => {
  const accounts = await start(page, 3600)
  const { a } = accounts
  await tile(page, 'Routine').click()
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  await page.getByLabel('Breakdown title').fill('Edited meanwhile')
  // The save starts when the title is left.
  delete accounts.a
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByText('Your unsaved edits are kept in this browser.')).toBeVisible()
  await expect(page.getByText(/expired/)).toHaveCount(0)
  accounts.a = a
  await reconnect(page).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(page.getByRole('heading', { name: 'Edited meanwhile' })).toBeVisible()
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  expect(await a.drive.contents.get('a-Routine')!.text()).toContain('Edited meanwhile')
})

test('on an open Breakdown that still has a connection, closing Google’s window says so', async ({ page }) => {
  await start(page, 3600)
  await tile(page, 'Routine').click()
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  await page.route('https://www.googleapis.com/**', route => route.abort())
  await page.clock.runFor(4000)
  await reconnect(page).click()
  await answerSignIn(page, 'closed')
  await expect(page.getByText('Google sign-in closed or was blocked. Allow pop-ups and retry.')).toBeVisible()
})

test('a refresh while connected shows one library, never first the one without a connection', async ({ page }) => {
  await start(page, 3600)
  await page.addInitScript(() => {
    const seen = new Set<Element>()
    Object.assign(window, { __libraries: seen })
    new MutationObserver(() => {
      for (const library of document.querySelectorAll('section.drive .library')) seen.add(library)
    }).observe(document, { childList: true, subtree: true })
  })
  for (let refresh = 0; refresh < 3; refresh++) {
    await page.reload()
    await expect(cards(page)).toHaveText(['Routine', 'Routine shared'])
    await expect(button(page, 'Refresh')).toBeEnabled()
    expect(await page.evaluate(() => (window as never as { __libraries: Set<Element> }).__libraries.size)).toBe(1)
  }
})

test('a double-click on Reconnect connects, and the keyboard focus stays on the button', async ({ page }) => {
  await start(page)
  await expire(page)
  await reconnect(page).dblclick()
  await answerSignIn(page, { token: 'a', expiresIn: 2 * minute })
  await expect(button(page, 'Refresh')).toBeEnabled()

  await expire(page)
  await reconnect(page).press('Enter')
  const cancel = page.getByRole('button', { name: 'Cancel connection' })
  await expect(cancel).toBeFocused()
  await cancel.press('Enter')
  await expect(reconnect(page)).toBeFocused()
})
