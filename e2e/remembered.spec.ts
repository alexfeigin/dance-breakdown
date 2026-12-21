import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold } from './fakeGoogle'
import { makeBreakdown } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

// A refresh while connected changes nothing on screen and downloads nothing unchanged (#21).

async function owner(id: string, titles: string[]) {
  const target = account(id, id + '@example.test')
  const { drive } = target
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  const practice = drive.seedFolder(videos.id, 'Practice', true)
  const signal = new AbortController().signal
  for (const title of titles) {
    await drive.upload({ id: id + '-' + title.replace(/\W/g, ''), create: { parent: docs.id, name: title + '.breakdown' },
      data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title })))], { type: 'application/json' }) }, signal)
  }
  await drive.upload({ id: id + '-clip', create: { parent: practice.id, name: 'Clip.webm' },
    data: new Blob(['clip'], { type: 'video/webm' }) }, signal)
  return Object.assign(target, { videos, practice })
}

const cards = (page: Page) => page.locator('section.drive .card-link h2')
function countDownloads(page: Page) {
  const downloads: string[] = []
  page.on('request', request => {
    if (request.url().includes('alt=media')) downloads.push(request.url())
  })
  return downloads
}
async function connect(page: Page, token: string) {
  await page.getByRole('button', { name: 'Open from Google Drive' }).click()
  await answerSignIn(page, { token, expiresIn: 3600 })
}

test('a reload shows the same tiles and previews before Drive answers, and downloads nothing unchanged', async ({ page }) => {
  const a = await owner('a', ['Routine', 'Warmup'])
  await fakeDriveApi(page, { a })
  await page.goto('')
  await connect(page, 'a')
  await expect(cards(page)).toHaveText(['Routine', 'Warmup'])

  // Drive holds every answer: the remembered view must not wait for it.
  const release = hold(a)
  const downloads = countDownloads(page)
  await page.reload()
  await expect(cards(page)).toHaveText(['Routine', 'Warmup'])
  await expect(page.getByText('Loading preview…')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Open from Google Drive' })).toHaveCount(0)
  release()

  // Revalidation finds a document deleted elsewhere and drops only that tile.
  a.drive.files.find(file => file.name === 'Warmup.breakdown')!.trashed = true
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(cards(page)).toHaveText(['Routine'])
  expect(downloads).toEqual([])

  // Opening a remembered Breakdown shows it at once.
  await cards(page).first().click()
  await expect(page.getByLabel('Breakdown title').or(page.getByRole('heading', { name: 'Routine' })).first()).toBeVisible()
  expect(downloads).toEqual([])
})

test('a rejected token hides the remembered tiles and leaves only the expiry message', async ({ page }) => {
  const a = await owner('a', ['Routine'])
  const accounts: Record<string, typeof a> = { a }
  await fakeDriveApi(page, accounts)
  await page.goto('')
  await connect(page, 'a')
  await expect(cards(page)).toHaveText(['Routine'])
  delete accounts.a
  await page.reload()
  await expect(page.locator('.page > [role="alert"]')).toHaveText('Drive access expired. Reconnect to continue. You can still work locally.')
  await expect(page.locator('section.drive')).toHaveCount(0)
})

test('switching accounts never shows one account’s tiles under the other, and each keeps its own', async ({ page }) => {
  const a = await owner('a', ['A routine'])
  const b = await owner('b', ['B routine'])
  await fakeDriveApi(page, { a, b })
  await page.goto('')
  await connect(page, 'a')
  await expect(cards(page)).toHaveText(['A routine'])
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, { token: 'b', expiresIn: 3600 })
  await expect(cards(page)).toHaveText(['B routine'])
  await page.reload()
  await expect(cards(page)).toHaveText(['B routine'])

  // Back to A: A's previews come from this browser, not a new download.
  const downloads = countDownloads(page)
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, { token: 'a', expiresIn: 3600 })
  await expect(cards(page)).toHaveText(['A routine'])
  await expect(page.getByText('Loading preview…')).toHaveCount(0)
  expect(downloads).toEqual([])
})

test('Disconnect forgets the remembered view, even with writes still queued', async ({ page }) => {
  const a = await owner('a', ['Routine', 'Warmup', 'Cooldown'])
  await fakeDriveApi(page, { a })
  await page.goto('')
  await connect(page, 'a')
  await page.getByLabel('Drive account').click()
  // Disconnect as soon as the tiles appear, while previews may still be stored.
  await expect(cards(page)).toHaveCount(3)
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(page.locator('section.drive')).toHaveCount(0)
  await page.waitForTimeout(200)
  const stored = await page.evaluate(() => new Promise<number>(resolve => {
    const request = indexedDB.open('dance-breakdown-drive')
    request.onsuccess = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('views')) return resolve(0)
      const count = db.transaction('views').objectStore('views').count()
      count.onsuccess = () => resolve(count.result)
    }
  }))
  expect(stored).toBe(0)

  // Reconnecting downloads the previews again.
  const downloads = countDownloads(page)
  await connect(page, 'a')
  await expect(cards(page)).toHaveText(['Routine', 'Warmup', 'Cooldown'])
  await expect.poll(() => downloads.length).toBe(3)
})

test('when the Drive view database is blocked, Drive still connects and a reload still restores the connection', async ({ page }) => {
  // Only the remembered-view database fails. Blocking all of IndexedDB stops local storage, a separate case.
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name: string, version?: number) {
      if (name === 'dance-breakdown-drive') throw new DOMException('Blocked by the test', 'UnknownError')
      return open.call(this, name, version)
    }
  })
  const a = await owner('a', ['Routine'])
  await fakeDriveApi(page, { a })
  await page.goto('')
  await connect(page, 'a')
  await expect(cards(page)).toHaveText(['Routine'])
  await page.reload()
  await expect(cards(page)).toHaveText(['Routine'])
})

const tab = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const folderTile = (page: Page, name: string) => page.locator('.folders').getByText(name, { exact: true })
const videoNames = (page: Page) => page.locator('.video-tile .file')

test('switching tabs and folders shows visited listings at once, then applies Drive’s answer', async ({ page }) => {
  const a = await owner('a', ['Routine'])
  await fakeDriveApi(page, { a })
  await page.goto('')
  await connect(page, 'a')
  await expect(cards(page)).toHaveText(['Routine'])
  await tab(page, 'Videos').click()
  await folderTile(page, 'Practice').click()
  await expect(videoNames(page)).toHaveText(['Clip.webm'])
  await tab(page, 'Breakdowns').click()
  await expect(cards(page)).toHaveText(['Routine'])

  // Drive holds every answer, yet every visited listing appears immediately.
  const release = hold(a)
  await tab(page, 'Videos').click()
  await expect(folderTile(page, 'Practice')).toBeVisible()
  await expect(tab(page, 'Breakdowns')).toBeEnabled()
  await folderTile(page, 'Practice').click()
  await expect(videoNames(page)).toHaveText(['Clip.webm'])
  await tab(page, 'Breakdowns').click()
  await expect(cards(page)).toHaveText(['Routine'])

  // A late answer for a folder that was left never replaces the one on screen.
  await a.drive.upload({ id: 'late', create: { parent: a.practice.id, name: 'Late.webm' },
    data: new Blob(['late'], { type: 'video/webm' }) }, new AbortController().signal)
  release()
  await page.waitForLoadState('networkidle')
  await expect(cards(page)).toHaveText(['Routine'])
  await expect(page.locator('section.drive [role="alert"]')).toHaveCount(0)

  // The refreshed listing is remembered: Practice now shows the new video at once.
  const releaseAgain = hold(a)
  await tab(page, 'Videos').click()
  await folderTile(page, 'Practice').click()
  await expect(videoNames(page)).toHaveText(['Clip.webm', 'Late.webm'])
  releaseAgain()
})

test('visited folders survive a reload, and a move updates the source listing', async ({ page }) => {
  const a = await owner('a', ['Routine'])
  await fakeDriveApi(page, { a })
  await page.goto('')
  await connect(page, 'a')
  await tab(page, 'Videos').click()
  await folderTile(page, 'Practice').click()
  await expect(videoNames(page)).toHaveText(['Clip.webm'])

  const release = hold(a)
  await page.reload()
  await expect(videoNames(page)).toHaveText(['Clip.webm'])
  release()

  // Move the video up to Videos, then return to Practice while Drive is held.
  await page.getByLabel('Actions for Clip.webm').click()
  await page.getByRole('button', { name: 'Move to folder' }).click()
  await page.getByRole('navigation', { name: 'Drive folders' }).getByRole('button', { name: 'Videos' }).click()
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(videoNames(page)).toHaveText(['Clip.webm'])
  // The moved video shows before Drive's listing returns; let that listing finish first.
  await expect(folderTile(page, 'Practice')).toBeEnabled()
  const releaseAgain = hold(a)
  await folderTile(page, 'Practice').click()
  await expect(videoNames(page)).toHaveCount(0)
  releaseAgain()
})

test('Refresh waits for Drive instead of showing the remembered listing', async ({ page }) => {
  const a = await owner('a', ['Routine'])
  await fakeDriveApi(page, { a })
  await page.goto('')
  await connect(page, 'a')
  await expect(cards(page)).toHaveText(['Routine'])
  const release = hold(a)
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeDisabled()
  release()
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled()
  await expect(cards(page)).toHaveText(['Routine'])
})
