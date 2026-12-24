import type { Page } from '@playwright/test'
import { breakIndexedDB, expect, importFile, seedStorage, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

// One style for controls and messages, on every screen (#54).

const signal = new AbortController().signal

async function openLesson(page: Page, capabilities: object = {}) {
  const me = account('me', 'teacher@example.test')
  const { drive } = me
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  await drive.upload({ id: 'clip', create: { parent: videos.id, name: 'Class.webm' }, data: new Blob(['x'], { type: 'video/webm' }) }, signal)
  const add = async (id: string, video: boolean) => {
    const plan = makeBreakdown({ title: 'Lesson', patterns: [makePattern({ title: 'Whip' })], video: video ? { kind: 'drive', id: 'clip' } : null })
    const file = await drive.upload({ id, create: { parent: docs.id, name: id + '.breakdown' },
      data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) }, signal)
    Object.assign(file.capabilities!, capabilities)
  }
  await add('lesson', false)
  await add('filmed', true)
  await fakeDriveApi(page, { me })
  const open = async (id: string) => {
    await page.goto('/#/drive/' + id)
    await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
    await answerSignIn(page, { token: 'me', expiresIn: 3600 })
    await expect(page.getByRole('heading', { name: 'Lesson' })).toBeVisible()
  }
  return { drive, open }
}

test('a file that can’t be imported is explained in the app’s own dialog', async ({ page }) => {
  const native: string[] = []
  page.on('dialog', dialog => { native.push(dialog.message()); void dialog.dismiss() })
  await page.goto('')
  await page.locator('summary', { hasText: 'Backup' }).click()
  await page.getByLabel('Import a Breakdown or backup (.json)…').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('nope') })
  const dialog = page.getByRole('dialog', { name: 'Couldn’t import the file' })
  await expect(dialog).toContainText('That file isn’t valid JSON.')
  await expect(dialog.getByRole('button')).toHaveText(['OK'])
  await expect(dialog.getByRole('button', { name: 'OK' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  // It can be tried again at once.
  await page.keyboard.press('Escape')
  await importFile(page, 'good.json', JSON.stringify(exportBreakdown(makeBreakdown({ title: 'Imported' }))))
  await expect(page.getByRole('heading', { name: 'Imported' })).toBeVisible()
  expect(native).toEqual([])
})

test('a failed discard of a damaged save is explained on the storage page', async ({ page }) => {
  await breakIndexedDB(page)
  await seedStorage(page, { local: { 'wcs-sequence-planner:pending': '{"plans": [' } })
  await page.goto('')
  await page.evaluate(() => { Storage.prototype.removeItem = () => { throw new DOMException('Blocked by the test') } })
  await page.getByRole('button', { name: 'Discard damaged save and reload' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Discard and reload' }).click()
  await expect(page.getByRole('dialog', { name: 'Couldn’t discard the pending save' })).toContainText('Check storage access and retry.')
})

test('no screen of the library is wider than the window', async ({ page }) => {
  const name = 'A pattern with quite a long name that has to share its row'
  // The count of uses takes room from the name.
  const plan = JSON.parse(JSON.stringify(makeBreakdown({ title: 'Class', patterns: [makePattern({ title: name }), makePattern({ title: 'Whip' })] })))
  await seedStorage(page, { plans: [{ ...plan, id: 'p' }], library: [{ id: 'a', name }, { id: 'b', name: 'Whip' }] })
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  await page.goto('/#/library')
  await expect(page.getByRole('button', { name: 'Remove ' + name })).toBeInViewport({ ratio: 1 })
  expect(await overflow()).toBe(0)
  await page.goto('')
  await expect(page.getByRole('heading', { name: 'Class' })).toBeVisible()
  expect(await overflow()).toBe(0)
})

test('someone who can only view isn’t told to add a video', async ({ page }) => {
  const { open } = await openLesson(page, { canEdit: false })
  await open('lesson')
  await expect(page.getByText('View only')).toBeVisible()
  await expect(page.getByText('This Breakdown has no video. Step through the patterns below.')).toBeVisible()
  await expect(page.getByText(/Add one in the editor/)).toHaveCount(0)
  // A Drive Breakdown is still a Breakdown in the menu.
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Breakdowns' })).toHaveClass(/active/)
})

test('a message looks like what happened: half-done sharing is a warning, a failed save an error, until it is resolved', async ({ page }) => {
  const { drive, open } = await openLesson(page)
  drive.deniedShares.add('clip')
  await open('filmed')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const invite = async (email: string) => {
    await dialog.getByLabel('Email').fill(email)
    await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  }
  await invite('one@example.test')
  await expect(dialog.locator('.message.warning')).toContainText('Video: Access unconfirmed.')
  drive.deniedShares.clear()
  await invite('two@example.test')
  await expect(dialog.locator('.message.info')).toContainText('Video: Viewer granted.')
  await expect(dialog.locator('.message.warning')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Close' }).click()
  // Each seek button says its direction, which only its icon shows.
  await expect(page.getByRole('button', { name: 'Back 5 seconds' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Forward 5 seconds' })).toBeVisible()

  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  const offline = (route: { abort(): Promise<void> }) => route.abort()
  await page.route('https://www.googleapis.com/**', offline)
  await page.getByLabel('Breakdown title').fill('Changed')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.locator('.drive-bar .message.error')).toContainText('Save unconfirmed.')
  await page.unroute('https://www.googleapis.com/**', offline)
  await page.getByRole('button', { name: 'Retry save' }).click()
  await expect(page.getByText('Synced')).toBeVisible()
  await expect(page.locator('.drive-bar .message.error')).toHaveCount(0)
})

test('Save to Google Drive from a tile shows its outcome below the header, not under it', async ({ page }) => {
  await openLesson(page)
  const plans = Array.from({ length: 6 }, (_, i) => ({ ...JSON.parse(JSON.stringify(makeBreakdown({ title: 'Local ' + i }))), id: 'l' + i,
    video: { kind: 'local', fileName: 'x.webm' } }))
  await seedStorage(page, { plans, library: [] })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.locator('.drive .card-link')).toHaveCount(2)
  const tile = page.locator('.local .breakdown-card').last()
  await tile.locator('summary').click()
  await tile.getByRole('button', { name: 'Save to Google Drive' }).click()
  await expect(page.locator('.save-row .message.warning')).toContainText('re-open its video first')
  const top = async (selector: string) => (await page.locator(selector).boundingBox())!
  await expect.poll(async () => (await top('.save-row')).y - ((await top('.app-bar')).y + (await top('.app-bar')).height)).toBeGreaterThanOrEqual(0)
})

test('a video that can’t be added is an error, and an unchecked list a warning', async ({ page }) => {
  const { drive, open } = await openLesson(page)
  await open('lesson')
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByRole('button', { name: 'Add video' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: 'Class.webm' })).toBeVisible()
  drive.writable = false
  await dialog.getByRole('button', { name: 'Class.webm' }).click()
  const offline = (route: { abort(): Promise<void> }) => route.abort()
  await page.route('https://www.googleapis.com/**', offline)
  await dialog.getByRole('button', { name: 'Save video' }).click()
  await expect(page.locator('.drive-bar .message.error')).toBeVisible()
  await page.unroute('https://www.googleapis.com/**', offline)
  await page.getByText('All Breakdowns').click()
  await page.route('https://www.googleapis.com/**', offline)
  await page.getByRole('button', { name: 'Recent on Drive' }).click()
  await expect(page.locator('.message.warning')).toContainText('Could not check your recent Breakdowns in Drive.')
})
