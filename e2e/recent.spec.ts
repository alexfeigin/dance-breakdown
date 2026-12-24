import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold, installFakeSignIn } from './fakeGoogle'
import { DriveError } from '../src/lib/drive'
import { makeBreakdown } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

// Recent comes from Google Drive's last-viewed time (#34).

const signal = new AbortController().signal
async function dancer(id = 'dancer', title = 'Routine') {
  const target = account(id, id + '@example.test')
  const { drive } = target
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  drive.seedFolder(root.id, 'Videos', true)
  const add = (title: string, parent = docs.id) => drive.upload({ id: id + '-' + title, create: { parent, name: title + '.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title })))], { type: 'application/json' }) }, signal)
  const doc = await add(title)
  const shared = Object.assign(await add(title + '-shared', 'elsewhere'), { ownedByMe: false, parents: undefined, capabilities: { canDownload: true } })
  return Object.assign(target, { doc, shared })
}
async function connect(page: Page, token = 'dancer', expiresIn = 3600) {
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token, expiresIn })
}
const recentTab = (page: Page) => page.getByRole('button', { name: 'Recent on Drive' })
const recentItems = (page: Page) => page.locator('.recents a')
const tile = (page: Page, name: string) => page.locator('section.drive').getByRole('heading', { name, exact: true })
async function open(page: Page, title: string) {
  await tile(page, title).click()
  // Only a confirmed open has the Share action.
  await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeVisible()
  await page.getByText('All Breakdowns').click()
}

test('Recent survives a refresh and Disconnect, and a second browser shows the same items', async ({ page, browser, baseURL }) => {
  const me = await dancer()
  await fakeDriveApi(page, { dancer: me })
  await page.goto('')
  await connect(page)
  await open(page, 'Routine')
  await open(page, 'Routine-shared')
  const both = [/Routine-shared/, /Routine\.breakdown/]
  await recentTab(page).click()
  await expect(recentItems(page)).toHaveText(both)
  expect(me.drive.viewWrites).toEqual(['dancer-Routine', 'dancer-Routine-shared'])

  // On screen after a refresh before Drive answers.
  const release = hold(me)
  await page.reload()
  await recentTab(page).click()
  await expect(recentItems(page)).toHaveText(both)
  release()

  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.locator('section.drive')).toHaveCount(0)
  await connect(page)
  await recentTab(page).click()
  await expect(recentItems(page)).toHaveText(both)

  const context = await browser.newContext({ baseURL })
  const second = await context.newPage()
  await installFakeSignIn(second)
  await fakeDriveApi(second, { dancer: me })
  await second.goto('')
  await connect(second)
  await recentTab(second).click()
  await expect(recentItems(second)).toHaveText(both)
  await context.close()
  // Listing, previews and reloads are not views.
  expect(me.drive.viewWrites).toHaveLength(2)
})

test('an open counts as one view through polls and a reconnect, and opens even if Drive refuses to record it', async ({ page }) => {
  await page.clock.install()
  const me = await dancer()
  me.drive.viewError = new DriveError('Denied')
  await fakeDriveApi(page, { dancer: me })
  await page.goto('')
  await connect(page, 'dancer', 60)
  await tile(page, 'Routine').click()
  const share = page.getByRole('button', { name: 'Share', exact: true })
  await expect(share).toBeVisible()
  const answered = me.answered
  await page.clock.runFor(10_000)
  await expect.poll(() => me.answered).toBeGreaterThan(answered)
  await page.clock.fastForward('01:00')
  await expect(share).toHaveCount(0)
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await answerSignIn(page, { token: 'dancer', expiresIn: 3600 })
  await expect(share).toBeVisible()
  expect(me.drive.viewWrites).toEqual(['dancer-Routine'])
})

test('opening an item from an outdated list says it is no longer available, and it leaves Recent', async ({ page }) => {
  const me = await dancer()
  await fakeDriveApi(page, { dancer: me })
  await page.goto('')
  await connect(page)
  await open(page, 'Routine-shared')
  await recentTab(page).click()
  const release = hold(me)
  me.drive.files = me.drive.files.filter(file => file !== me.shared)
  await recentItems(page).click()
  release()
  const message = page.getByText('This Breakdown is no longer available to you.')
  await expect(message).toBeVisible()
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(message).toBeVisible()
  await page.getByText('All Breakdowns').click()
  await expect(tile(page, 'Routine')).toBeVisible()
  await expect(recentTab(page)).toHaveCount(0)
})

test('being offline is not reported as lost access, and Recent stays', async ({ page }) => {
  const me = await dancer()
  await fakeDriveApi(page, { dancer: me })
  await page.goto('')
  await connect(page)
  await open(page, 'Routine')
  const offline = (route: { abort(): Promise<void> }) => route.abort()
  await page.route('https://www.googleapis.com/**', offline)
  await recentTab(page).click()
  await expect(page.getByText('Could not check your recent Breakdowns in Drive.', { exact: false })).toBeVisible()
  await recentItems(page).click()
  await expect(page.getByText('Could not open this Breakdown. Check your connection and retry.')).toBeVisible()
  await expect(page.getByText(/no longer available/)).toHaveCount(0)
  await page.getByText('All Breakdowns').click()
  await recentTab(page).click()
  await expect(recentItems(page)).toHaveText([/Routine/])

  // A refresh without a connection keeps the list too, with a way back.
  await page.reload()
  await expect(page.locator('.notice > [role="alert"]')).toContainText('Check your connection')
  await recentTab(page).click()
  await expect(recentItems(page)).toHaveText([/Routine/])
  await page.unroute('https://www.googleapis.com/**', offline)
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await answerSignIn(page, { token: 'dancer', expiresIn: 3600 })
  // Reconnecting stays on Recent.
  await expect(page.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
  await expect(recentItems(page)).toHaveText([/Routine/])
  await page.getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await expect(tile(page, 'Routine')).toBeVisible()
})

test('after expiry Recent stays with Reconnect, through refreshes, until Disconnect or another account', async ({ page }) => {
  await page.clock.install()
  const me = await dancer()
  const other = await dancer('other', 'Practice')
  await fakeDriveApi(page, { dancer: me, other })
  await page.goto('')
  await connect(page, 'dancer', 120)
  await open(page, 'Routine')
  await recentTab(page).click()
  await page.clock.fastForward('02:01')
  const reconnect = page.getByRole('button', { name: 'Reconnect' })
  for (let refreshes = 0; refreshes < 3; refreshes++) {
    await expect(reconnect).toBeEnabled()
    await expect(page.locator('section.drive')).toContainText('dancer@example.test')
    await expect(recentItems(page)).toHaveText([/Routine/])
    await page.reload()
    await recentTab(page).click()
  }

  // Closing Google's window leaves the list and the button.
  await reconnect.click()
  await answerSignIn(page, 'closed')
  await expect(reconnect).toBeEnabled()
  await expect(recentItems(page)).toHaveText([/Routine/])

  // Another account shows only its own.
  await reconnect.click()
  await answerSignIn(page, { token: 'other', expiresIn: 120 })
  await expect(tile(page, 'Practice')).toBeVisible()
  await expect(page.getByText('Routine')).toHaveCount(0)
  await expect(recentTab(page)).toHaveCount(0)
  await open(page, 'Practice')
  await expect(recentTab(page)).toBeVisible()
  await page.clock.fastForward('02:01')
  await recentTab(page).click()
  await expect(recentItems(page)).toHaveText([/Practice/])
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.locator('section.drive')).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Google Drive', exact: true })).toBeEnabled()
  await expect(recentItems(page)).toHaveCount(0)
})

test('two tabs that expire together both keep Recent through a refresh', async ({ page, context }) => {
  const me = await dancer()
  const second = await context.newPage()
  await installFakeSignIn(second)
  for (const tab of [page, second]) {
    await tab.clock.install()
    await fakeDriveApi(tab, { dancer: me })
  }
  await page.goto('')
  await connect(page, 'dancer', 120)
  await open(page, 'Routine')
  await expect(recentTab(page)).toBeVisible()
  await second.goto('')
  await expect(recentTab(second)).toBeVisible()
  for (const tab of [page, second]) await tab.clock.fastForward('02:01')
  for (const tab of [page, second]) {
    await recentTab(tab).click()
    await expect(recentItems(tab)).toHaveText([/Routine/])
    await tab.reload()
    await recentTab(tab).click()
    await expect(recentItems(tab)).toHaveText([/Routine/])
    await expect(tab.getByRole('button', { name: 'Reconnect' })).toBeEnabled()
  }
})

test('a switch in another tab changes Recent here too, and a failed switch after it keeps that account’s', async ({ page, context }) => {
  const me = await dancer()
  const other = await dancer('other', 'Practice')
  await other.drive.view({ id: 'other-Practice' }, new Date().toISOString(), new AbortController().signal)
  const second = await context.newPage()
  await installFakeSignIn(second)
  for (const tab of [page, second]) await fakeDriveApi(tab, { dancer: me, other })
  const switchTo = async (tab: Page, token: string) => {
    await tab.getByLabel('Drive account').click()
    await tab.getByRole('button', { name: 'Switch account' }).click()
    await answerSignIn(tab, { token, expiresIn: 3600 })
  }
  await page.goto('')
  await connect(page)
  await open(page, 'Routine')
  await second.goto('')
  await expect(tile(second, 'Routine')).toBeVisible()
  await switchTo(second, 'other')
  await expect(tile(second, 'Practice')).toBeVisible()
  // This tab followed, with nothing of the account it showed before.
  await expect(tile(page, 'Practice')).toBeVisible()
  await expect(page.getByText(/Routine|dancer@example/)).toHaveCount(0)

  await page.route('**/drive/v3/about**', route => route.abort())
  await switchTo(page, 'dancer')
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeEnabled()
  await recentTab(page).click()
  await expect(recentItems(page)).toHaveText([/Practice/])
  await expect(page.locator('section.drive')).toContainText('other@example.test')
  await expect(page.getByText(/Routine|dancer@example/)).toHaveCount(0)
})

test('an item that could not be checked stays, with a warning', async ({ page }) => {
  const me = await dancer()
  await fakeDriveApi(page, { dancer: me })
  await page.goto('')
  await connect(page)
  await open(page, 'Routine')
  await expect(recentTab(page)).toBeVisible()
  await page.route('**/drive/v3/files/dancer-Routine?**', route => route.abort())
  await recentTab(page).click()
  await expect(page.getByText('Could not check your recent Breakdowns in Drive.', { exact: false })).toBeVisible()
  await expect(recentItems(page)).toHaveText([/Routine/])
})

test('a first sign-in that fails shows nothing of the account another tab connected meanwhile', async ({ page, context }) => {
  const me = await dancer()
  const other = await dancer('other', 'Practice')
  const second = await context.newPage()
  await installFakeSignIn(second)
  for (const tab of [page, second]) await fakeDriveApi(tab, { dancer: me, other })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await second.goto('')
  await connect(second, 'other')
  await open(second, 'Practice')
  await recentTab(second).click()
  await expect(recentItems(second)).toHaveText([/Practice/])

  await page.route('**/drive/v3/about**', route => route.abort())
  await answerSignIn(page, { token: 'dancer', expiresIn: 3600 })
  await expect(page.getByRole('alert')).toContainText('Check your connection')
  await expect(page.getByRole('button', { name: 'Google Drive', exact: true })).toBeEnabled()
  // The other account's list would be read from storage after the message shows.
  await page.waitForTimeout(300)
  await expect(page.locator('section.drive')).toHaveCount(0)
})
