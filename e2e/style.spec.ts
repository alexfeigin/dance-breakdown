import { readFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import { breakIndexedDB, expect, importFile, seedStorage, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, holdSaves } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

// One style for controls and messages, on every screen (#54).

const signal = new AbortController().signal
const practiceVideo = 'e2e/practice.webm'

async function openLesson(page: Page, capabilities: object = {}) {
  const me = account('me', 'teacher@example.test')
  const { drive } = me
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  await drive.upload({ id: 'clip', create: { parent: videos.id, name: 'Class.webm' }, data: new Blob([new Uint8Array(await readFile(practiceVideo))], { type: 'video/webm' }) }, signal)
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
  return { me, drive, open }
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

/** One Local Breakdown, stored before the app opens. */
const seedLocal = (page: Page, title: string) =>
  seedStorage(page, { plans: [{ ...JSON.parse(JSON.stringify(makeBreakdown({ title }))), id: 'l' }], library: [] })

async function connect(page: Page) {
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.locator('.drive .card-link')).toHaveCount(2)
}

test('a failure that arrives while a question is open is shown after it', async ({ page }) => {
  await seedLocal(page, 'Kept')
  await page.goto('')
  await page.evaluate(() => {
    const text = File.prototype.text
    File.prototype.text = async function () {
      await new Promise<void>(resolve => { (window as unknown as { go: () => void }).go = resolve })
      return text.call(this)
    }
  })
  await page.locator('summary', { hasText: 'Backup' }).click()
  await page.getByLabel('Import a Breakdown or backup (.json)…').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('nope') })
  await page.keyboard.press('Escape')
  await page.locator('.breakdown-card summary').click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  const question = page.getByRole('dialog', { name: 'Delete Breakdown?' })
  await expect(question).toBeVisible()
  await page.evaluate(() => (window as unknown as { go: () => void }).go())
  await question.getByRole('button', { name: 'Cancel' }).click()
  const failure = page.getByRole('dialog', { name: 'Couldn’t import the file' })
  await expect(failure).toContainText('That file isn’t valid JSON.')
  await expect(failure.getByRole('button', { name: 'OK' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Kept' })).toBeVisible()
})

test('a save the user stops isn’t an error, and keeps its look during a sign-in', async ({ page }) => {
  const { me } = await openLesson(page)
  await seedLocal(page, 'Local')
  await connect(page)
  const release = holdSaves(me)
  await page.locator('.local .breakdown-card summary').click()
  await page.locator('.local').getByRole('button', { name: 'Save to Google Drive' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save to Drive' }).click()
  await expect(page.locator('.save-row .message.busy')).toBeVisible()
  await page.getByRole('button', { name: 'Cancel upload' }).click()
  const stopped = page.locator('.save-row .message.warning')
  await expect(stopped).toContainText('Check Drive and retry. Browser copy kept.')
  await page.locator('summary', { hasText: 'teacher@example.test' }).click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await expect(page.getByRole('button', { name: 'Cancel sign-in' })).toBeVisible()
  await expect(stopped).toBeVisible()
  release()
})

test('a deletion that worked is a warning when its video couldn’t be checked', async ({ page }) => {
  const { drive } = await openLesson(page)
  await connect(page)
  drive.contents.set('lesson', new Blob(['nope']))
  drive.files.find(file => file.id === 'lesson')!.sha256Checksum = 'changed'
  const tile = page.locator('.drive .breakdown-card', { hasText: 'Drive video' })
  await tile.locator('summary').click()
  await tile.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(page.locator('.drive .message.warning')).toContainText('Breakdown moved to trash. Could not check all video references.')
  await expect(page.locator('.drive .message.error')).toHaveCount(0)
})

test('a video that is too large is explained in a dialog', async ({ page }) => {
  await seedLocal(page, 'Local')
  await page.goto('/#/breakdown/l')
  await page.locator('summary', { hasText: 'Add video' }).click()
  await page.getByLabel('Open a video from this device').evaluate(input => {
    const file = new File(['clip'], 'large.mp4', { type: 'video/mp4' })
    Object.defineProperty(file, 'size', { value: 250_000_001 })
    Object.defineProperty(input, 'files', { value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  const dialog = page.getByRole('dialog', { name: 'Couldn’t add the video' })
  await expect(dialog).toContainText('exceeds the 250 MB limit')
  await dialog.getByRole('button', { name: 'OK' }).click()
  await expect(page.locator('summary', { hasText: 'Add video' })).toBeVisible()
})

// The layout of whole screens (#73).

const classPlan = () => ({ ...JSON.parse(JSON.stringify(makeBreakdown({
  title: 'Tuesday improvers: footwork variations', song: 'A song title – Some Artist', bpm: 104,
  description: 'Class three. Work on footwork inside patterns everybody already knows.',
  patterns: [makePattern({ title: 'Whip', timestamp: 0 }), makePattern({ title: 'Tuck turn', timestamp: 1 }), makePattern({ title: 'Sugar push' })],
}))), id: 'class', video: { kind: 'local', fileName: 'practice.webm' } })

const box = async (locator: Locator) => (await locator.boundingBox())!

test('the editor’s heading uses the width of the page, and its actions stay together', async ({ page }) => {
  await seedStorage(page, { plans: [classPlan()], library: [] })
  await page.goto('/#/breakdown/class')
  const song = page.getByLabel('Song', { exact: true })
  await expect(song).toHaveValue('A song title – Some Artist')
  // Nothing of the song is cut off.
  expect(await song.evaluate(input => input.scrollWidth - input.clientWidth)).toBeLessThanOrEqual(0)
  // The menu isn't left alone on a line.
  const copy = await box(page.getByRole('button', { name: 'Copy Breakdown', exact: true }))
  const more = await box(page.locator('.actions summary', { hasText: 'More' }))
  expect(more.y).toBeLessThan(copy.y + copy.height)
})

test('the time field of a pattern without a Cut opens under its name on a phone', async ({ page }) => {
  await seedStorage(page, { plans: [classPlan()], library: [] })
  await page.goto('/#/breakdown/class')
  const card = page.locator('.pattern').last()
  const name = await box(card.getByRole('combobox'))
  const add = card.getByRole('button', { name: 'Add a video time' })
  // Until then its button shares the line of the name.
  expect((await box(add)).y).toBeLessThan(name.y + name.height)
  await add.click()
  const time = card.getByLabel(/^Video time/)
  await expect(time).toBeFocused()
  if (page.viewportSize()!.width < 600) {
    // The page may have scrolled.
    const now = await box(card.getByRole('combobox'))
    expect((await box(time)).y).toBeGreaterThanOrEqual(now.y + now.height)
  }
})

test('stepping through patterns in View mode leaves the arrows in place', async ({ page }) => {
  await seedStorage(page, { plans: [classPlan()], library: [] })
  await page.goto('/#/breakdown/class/view')
  // Without a player there is nothing for its controls to do.
  await expect(page.getByRole('button', { name: 'Re-open video' }).or(page.getByLabel('Re-open video')).first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Back 5 seconds' })).toHaveCount(0)
  await page.getByLabel('Re-open video').setInputFiles(practiceVideo)
  await expect(page.getByRole('button', { name: 'Back 5 seconds' })).toBeEnabled()
  const next = page.getByRole('button', { name: 'Next pattern' })
  const before = await box(next)
  await next.click()
  await expect(page.getByRole('button', { name: 'Play from here' })).toBeVisible()
  expect(await box(next)).toEqual(before)
  await next.click()
  await expect(page.getByText('3 of 3')).toBeVisible()
})

test('Share names the Breakdown and the Video without breaking a word', async ({ page }) => {
  const { drive, open } = await openLesson(page)
  drive.files.find(file => file.id === 'filmed')!.name = 'Tuesday improvers.breakdown'
  await open('filmed')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const [breakdown, video] = [dialog.locator('h3 > span').first(), dialog.locator('h3 > span').last()]
  await expect(video).toHaveText('Video')
  expect((await box(breakdown)).height).toBe((await box(video)).height)
})

test('View mode of a Drive Breakdown keeps Share and Save a copy together', async ({ page }) => {
  const { open } = await openLesson(page)
  await open('filmed')
  const [share, copy] = [await box(page.getByRole('button', { name: 'Share', exact: true })), await box(page.getByRole('button', { name: 'Save a copy' }))]
  expect(Math.abs(copy.y - share.y)).toBeLessThan(2)
})

test('a long name in the Move Library can be read whole, and stays one line of text', async ({ page }) => {
  const name = 'A pattern with quite a long name that has to share its row'
  await seedStorage(page, { plans: [], library: [{ id: 'a', name }] })
  await page.goto('/#/library')
  const field = page.getByLabel('Pattern name', { exact: true })
  await expect(field).toHaveValue(name)
  expect(await field.evaluate(input => input.scrollWidth - input.clientWidth)).toBeLessThanOrEqual(0)
  await field.fill('Whip\nwith a turn')
  await expect(field).toHaveValue('Whip with a turn')
  await field.press('Enter')
  await expect(field).not.toBeFocused()
  await expect(field).toHaveValue('Whip with a turn')
})

test('on a small phone no main screen is wider than the window', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await openLesson(page)
  await seedStorage(page, { plans: [classPlan()], library: [{ id: 'a', name: 'Whip' }] })
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  for (const route of ['', 'library', 'breakdown/class', 'breakdown/class/view', 'breakdown/class/print']) {
    await page.goto('/#/' + route)
    await expect(page.locator('h1, .breakdown-title').first()).toBeVisible()
    expect(await overflow(), route).toBe(0)
    // The status of the header stays on one line.
    expect((await box(page.locator('.app-bar .status'))).height, route).toBeLessThan(25)
  }
  await page.goto('/#/drive/filmed')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.getByRole('heading', { name: 'Lesson' })).toBeVisible()
  expect(await overflow()).toBe(0)
})

test('confirming an input method’s text keeps the focus in a Move Library name', async ({ page }) => {
  await seedStorage(page, { plans: [], library: [{ id: 'a', name: 'Whip' }] })
  await page.goto('/#/library')
  const field = page.getByLabel('Pattern name', { exact: true })
  await field.focus()
  await field.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(field).toBeFocused()
  await field.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 })
  await expect(field).toBeFocused()
  await field.press('Enter')
  await expect(field).not.toBeFocused()
})

test('a line break in place of a space in a Move Library name becomes the space again', async ({ page }) => {
  await seedStorage(page, { plans: [], library: [{ id: 'a', name: 'Whip turn' }] })
  await page.goto('/#/library')
  const field = page.getByLabel('Pattern name', { exact: true })
  await expect(field).toHaveValue('Whip turn')
  const { height } = await box(field)
  await field.evaluate((area: HTMLTextAreaElement) => { area.focus(); area.setSelectionRange(4, 5) })
  await page.keyboard.insertText('\n')
  await expect(field).toHaveValue('Whip turn')
  expect(await field.evaluate((area: HTMLTextAreaElement) => area.selectionStart)).toBe(5)
  expect((await box(field)).height).toBe(height)
})

test('the main button of a handout’s images is on the next part to copy', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const patterns = Array.from({ length: 12 }, (_, i) => makePattern({ title: `Pattern ${i + 1}`, notes: 'One\nTwo\nThree\nFour' }))
  await seedStorage(page, { plans: [{ ...makeBreakdown({ title: 'Long', patterns }), id: 'long' }], library: [] })
  await page.goto('/#/breakdown/long/print')
  const copyImage = page.getByRole('button', { name: 'Copy image' })
  const dialog = page.getByRole('dialog')
  const parts = dialog.getByRole('listitem')
  const main = dialog.locator('button.primary')
  const isNext = async (index: number) => {
    await expect(main).toHaveCount(1)
    await expect(parts.nth(index).locator('button.primary')).toHaveText('Copy')
    await expect(dialog.getByRole('button', { name: 'Copied' })).toHaveCount(1)
    await expect(parts.nth(index - 1).getByRole('button', { name: 'Copied' })).toBeVisible()
  }
  await copyImage.click()
  await isNext(1)
  const count = await parts.count()
  expect(count).toBeGreaterThan(2)
  await parts.nth(1).getByRole('button', { name: 'Copy' }).click()
  await isNext(2)

  // Copying again starts over with part 1.
  await dialog.getByRole('button', { name: 'Done' }).click()
  await copyImage.click()
  await isNext(1)

  await parts.nth(count - 1).getByRole('button', { name: 'Copy' }).click()
  await expect(main).toHaveText('Done')
})
