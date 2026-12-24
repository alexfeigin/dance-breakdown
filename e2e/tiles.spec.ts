import { readFile } from 'node:fs/promises'
import type { Locator, Page } from '@playwright/test'
import { expect, seedStorage, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, holdSaves } from './fakeGoogle'
import { readDocument } from '../src/lib/driveDocuments'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'
import type { Breakdown } from '../src/lib/types'

const day = 86_400_000
const signal = new AbortController().signal
const segments = (cuts = false) => ['Sugar push', 'Whip'].map((title, i) => makePattern({ title, timestamp: cuts ? i : null }))

async function connect(page: Page, documents: Record<string, Partial<Breakdown>> = {}) {
  const me = account('me', 'teacher@example.test')
  const { drive } = me
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  for (const [id, fields] of Object.entries(documents)) {
    const plan = { ...makeBreakdown({ title: 'Lesson', patterns: segments() }), ...fields }
    await drive.upload({ id, create: { parent: docs.id, name: 'Lesson.breakdown' },
      data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) }, signal)
  }
  const recording = new Uint8Array(await readFile('e2e/practice.webm'))
  const addVideo = (id: string, name: string) => drive.upload({ id, create: { parent: videos.id, name },
    data: new Blob([recording], { type: 'video/webm' }) }, signal)
  await fakeDriveApi(page, { me })
  await page.goto('')
  const signIn = async () => {
    await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
    await answerSignIn(page, { token: 'me', expiresIn: 3600 })
    await expect(page.locator('.drive .card-link')).toHaveCount(Object.keys(documents).length)
    await expect(page.getByText('Loading preview…')).toHaveCount(0)
  }
  return { me, drive, docs, videos, addVideo, signIn, created: () => drive.files.filter(file => file.name === 'New breakdown.breakdown') }
}
const showVideos = (page: Page) => page.getByRole('button', { name: 'Videos', exact: true }).click()
const createWith = (page: Page, name: string) => page.getByRole('button', { name: 'Create Breakdown with ' + name, exact: true })

test('a video tile creates a Breakdown with that video', async ({ page }) => {
  const { drive, docs, addVideo, signIn, created } = await connect(page)
  await addVideo('one', 'Saturday.webm')
  await addVideo('two', 'Sunday.webm')
  await signIn()
  await showVideos(page)
  await createWith(page, 'Sunday.webm').click()
  await expect(page.getByLabel('Breakdown title')).toBeFocused()
  await expect(page.locator('video')).toBeVisible()
  await expect(page.getByText('Sunday.webm')).toBeVisible()
  expect(created().map(file => file.parents)).toEqual([[docs.id]])
  expect(readDocument(await drive.contents.get(created()[0].id)!.text()).video).toMatchObject({ id: 'two' })
  await page.getByText('All Breakdowns').click()
  await page.getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await expect(page.locator('.drive .card-link h2')).toHaveText(['New breakdown'])
})

test('Create Breakdown says when it is unconfirmed, and goes on with the same one', async ({ page }) => {
  const { addVideo, signIn, created } = await connect(page)
  await addVideo('one', 'Saturday.webm')
  await signIn()
  await showVideos(page)
  await page.route('https://www.googleapis.com/upload/drive/v3/**', route => route.abort(), { times: 1 })
  await createWith(page, 'Saturday.webm').click()
  await expect(page.getByRole('alert')).toHaveText('Could not confirm the new Breakdown. Choose Create Breakdown with “Saturday.webm” again to go on with the same one.')
  await createWith(page, 'Saturday.webm').click()
  await expect(page.getByLabel('Breakdown title')).toBeFocused()
  expect(created()).toHaveLength(1)
})

test('Create Breakdown shows only on videos that can be used, and is unavailable without a connection', async ({ page }) => {
  await page.clock.install()
  const { drive, videos, addVideo, signIn } = await connect(page)
  await signIn()
  await showVideos(page)
  await expect(page.getByText('Videos you add to a Breakdown appear here.')).toBeVisible()
  await addVideo('one', 'Good.webm')
  Object.assign(await addVideo('two', 'Large.webm'), { size: '300000000' })
  Object.assign(await addVideo('three', 'Locked.webm'), { capabilities: { canDownload: false } })
  await drive.upload({ id: 'text', create: { parent: videos.id, name: 'Notes.txt' }, data: new Blob(['x'], { type: 'text/plain' }) }, signal)
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.locator('.drive .footer-tile')).toHaveCount(4)
  await expect(page.getByRole('button', { name: /^Create Breakdown with/ })).toHaveCount(1)
  await expect(page.locator('.footer-tile', { hasText: 'Large.webm' })).toContainText('Over 250 MB')
  await expect(createWith(page, 'Good.webm')).toBeEnabled()
  await page.clock.fastForward('01:01:00')
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeVisible()
  await expect(createWith(page, 'Good.webm')).toBeDisabled()
})

test('Drive tiles that look the same say what differs, or are numbered', async ({ page }) => {
  const { signIn } = await connect(page, {
    cuts: { patterns: segments(true), createdAt: 1 }, newer: { createdAt: 3 }, older: { createdAt: 2 }, other: { title: 'Other' },
  })
  await signIn()
  const detail = (id: string) => page.locator(`.card-link[href*="${id}"] .detail`)
  await expect(detail('cuts')).toHaveText('2 Cuts')
  await expect(detail('older')).toHaveText('No Cuts · 1 of 2 alike')
  await expect(detail('newer')).toHaveText('No Cuts · 2 of 2 alike')
  await expect(detail('other')).toHaveCount(0)
})

test('Drive tiles whose songs differ only where they are cut off are numbered', async ({ page }) => {
  const song = 'A very long song title by a very long artist name, '
  const { signIn } = await connect(page, { live: { song: song + 'live', bpm: 110, createdAt: 1 }, studio: { song: song + 'studio', bpm: 110, createdAt: 2 } })
  await signIn()
  await expect(page.locator('.drive .detail')).toHaveText(['1 of 2 alike', '2 of 2 alike'])
  const cut = await page.locator('.drive .song-name').evaluateAll(names => names.map(name => name.scrollWidth > name.clientWidth))
  expect(cut).toEqual([true, true])
})

const box = async (locator: Locator) => (await locator.boundingBox())!
/** Tiles that share a top edge have footers that share theirs. */
async function expectAligned(tiles: Locator, footer: string) {
  const rows = new Map<number, number[]>()
  for (const tile of await tiles.all()) {
    const top = Math.round((await box(tile)).y)
    rows.set(top, [...rows.get(top) ?? [], (await box(tile.locator(footer))).y])
  }
  expect(Math.max(...[...rows.values()].map(row => row.length))).toBeGreaterThan(1)
  for (const row of rows.values()) expect(Math.max(...row) - Math.min(...row)).toBeLessThan(1)
}

test('footers in one row line up when the details of one tile wrap', async ({ page }) => {
  test.skip(page.viewportSize()!.width < 600, 'A phone shows one tile in a row.')
  const youtube = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' }
  const plans = [{ ...makeBreakdown({ title: 'Short' }) },
    { ...makeBreakdown({ title: 'Long', video: youtube, patterns: segments() }), updatedAt: Date.now() - 40 * day }]
  await seedStorage(page, { plans })
  const { addVideo, signIn, drive } = await connect(page, {
    short: { title: 'Short', patterns: [] }, long: { title: 'Long', video: youtube, updatedAt: Date.now() - 40 * day }, damaged: {},
  })
  drive.contents.set('damaged', new Blob(['{}'], { type: 'application/json' }))
  await addVideo('one', 'Short.webm')
  await addVideo('two', 'A recording with a name that is long enough for three lines in a tile.webm')
  await signIn()
  await expect(page.getByText('Preview unavailable')).toBeVisible()
  for (const place of ['.drive', '.local']) {
    // Without a wrapped one this would show nothing.
    const text = page.locator(place + ' .breakdown-card', { hasText: 'Long' }).locator('.meta > span')
    expect((await box(text)).height).toBeGreaterThan(30)
    await expectAligned(page.locator(place + ' .breakdown-card'), '.meta')
  }
  await showVideos(page)
  await expect(page.locator('.drive .footer-tile')).toHaveCount(2)
  await expectAligned(page.locator('.drive .footer-tile'), '.video-footer')
})

test('the video button shows an unsaved edit in place, keeps the focus and moves nothing', async ({ page }) => {
  const { me, signIn } = await connect(page, { lesson: {} })
  await signIn()
  await page.locator('.drive .card-link').click()
  await page.getByText('Edit breakdown').click()
  await expect(page.getByText('Synced')).toBeVisible()
  const button = page.getByRole('button', { name: 'Add video' })
  await expect(button).toBeEnabled()
  const [width, header] = [(await box(button)).width, (await box(page.locator('.breakdown-header'))).height]
  const release = holdSaves(me)
  await page.getByLabel('Song', { exact: true }).fill('A song')
  await button.focus()
  await expect.poll(() => me.savesWaiting).toBe(1)
  await expect(button).toBeDisabled()
  await expect(button).toHaveAccessibleDescription('Saving. Try again in a moment.')
  expect((await box(button)).width).toBe(width)
  expect((await box(page.locator('.breakdown-header'))).height).toBe(header)
  await page.keyboard.press('Enter')
  await expect(page.locator('.status')).toHaveText('Saving. Try again in a moment.')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  release()
  await expect(button).toBeEnabled()
  await expect(button).toBeFocused()
  await expect(button).toHaveAccessibleDescription('')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('dialog')).toBeVisible()
})

test('after a failed save the video button asks to save first', async ({ page }) => {
  const { signIn } = await connect(page, { lesson: {} })
  await signIn()
  await page.locator('.drive .card-link').click()
  await page.getByText('Edit breakdown').click()
  await page.route('https://www.googleapis.com/upload/drive/v3/**', route => route.abort(), { times: 1 })
  await page.getByLabel('Song', { exact: true }).fill('A song')
  const retry = page.getByRole('button', { name: 'Retry save' })
  await expect(retry).toBeEnabled()
  const button = page.getByRole('button', { name: 'Add video' })
  await expect(button).toBeDisabled()
  await expect(button).toHaveAccessibleDescription('Save your edits first.')
  // Playwright waits for a disabled button. A person can still tap it.
  await button.click({ force: true })
  await expect(page.locator('.status')).toHaveText('Save your edits first.')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await retry.click()
  await expect(button).toBeEnabled()
})
