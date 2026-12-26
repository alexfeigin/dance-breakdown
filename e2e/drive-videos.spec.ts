import type { Page } from '@playwright/test'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { connect, person, useDrive, type Person } from './fakeGoogle'
import { choose, expect, openFolder, openMenu, place, practiceVideo, secondVideo, test, tile } from './fixtures'

const lesson = (title: string, video?: string) => makeBreakdown({
  title, video: video ? { kind: 'drive', id: video } : null,
  patterns: [makePattern({ title: 'Whip', notes: 'Stay low', timestamp: 1 }), makePattern({ title: 'Anchor', timestamp: 2 })],
})
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name })
const player = (page: Page) => page.locator('video')

async function open(page: Page, ana: Person) {
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
}
const view = (page: Page, title: string) => choose(tile(page, title), 'Actions for ' + title + '.breakdown', 'View mode')
const home = (page: Page) => page.getByRole('link', { name: 'All Breakdowns' }).click()

/** Counts how often the page asks Drive for a video's bytes. */
function countDownloads(page: Page, id: string) {
  let count = 0
  page.on('request', request => { if (request.url().includes('/files/' + id + '?alt=media')) count++ })
  return () => count
}

test('a Drive video is attached, detached and trashed only after a yes', async ({ page }) => {
  const ana = person('ana')
  const plan = lesson('Routine')
  await ana.save('routine', plan)
  await ana.saveVideo('class', ana.drive.seedFolder(ana.videos.id, 'Practice', true).id)
  await open(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  const attach = async () => {
    await page.getByRole('button', { name: 'Add video' }).click()
    await openFolder(dialog(page, 'Add video'), 'Practice')
    await dialog(page, 'Add video').getByRole('button', { name: 'class.webm' }).click()
    await dialog(page, 'Save video?').getByRole('button', { name: 'Save video' }).click()
    await expect(player(page)).toBeVisible()
  }
  await attach()
  for (const answer of ['Cancel', 'Detach video']) {
    await page.getByRole('button', { name: 'Change video' }).click()
    await dialog(page, 'Change video').getByRole('button', { name: 'Detach video' }).click()
    await dialog(page, 'Detach video?').getByRole('button', { name: answer }).click()
  }
  await dialog(page, 'Keep the previous video?').getByRole('button', { name: 'Keep video' }).click()
  await expect(player(page)).toHaveCount(0)
  expect(ana.file('class').trashed).toBeFalsy()
  expect(await ana.saved('routine')).toMatchObject({ video: null, patterns: plan.patterns })

  const remove = async (answer: string) => {
    await openMenu(page, 'More')
    await page.getByRole('button', { name: 'Delete Breakdown' }).click()
    await dialog(page, 'Delete Breakdown?').getByRole('button', { name: answer }).click()
  }
  await remove('Cancel')
  await attach()
  await remove('Delete Breakdown')
  await expect(dialog(page, 'Keep the previous video?')).toContainText('“class.webm”')
  expect([ana.file('routine').trashed, ana.file('class').trashed]).toEqual([true, undefined])
  await dialog(page, 'Keep the previous video?').getByRole('button', { name: 'Move to trash' }).click()
  await expect.poll(() => ana.file('class').trashed).toBe(true)
})

test('an uploaded video replaces the old one and starts a Breakdown of its own', async ({ page }) => {
  const ana = person('ana')
  const plan = lesson('Routine', 'class')
  await ana.saveVideo('class')
  await ana.save('routine', plan)
  await open(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  await page.getByRole('button', { name: 'Change video' }).click()
  await page.getByLabel('Upload video').setInputFiles(secondVideo)
  await dialog(page, 'Save video?').getByRole('button', { name: 'Save video' }).click()
  await expect(dialog(page, 'Keep the previous video?')).toContainText('“class.webm”')
  ana.drive.writable = false
  await dialog(page, 'Keep the previous video?').getByRole('button', { name: 'Move to trash' }).click()
  await expect(page.getByText(/Video change saved. Could not confirm moving the video/)).toBeVisible()
  ana.drive.writable = true
  const second = ana.drive.files.find(file => file.name === 'second.webm')!
  expect(second.parents).toEqual([ana.videos.id])
  expect(await ana.saved('routine')).toMatchObject({ video: { id: second.id }, patterns: plan.patterns })

  await home(page)
  await place(page, 'Google Drive').getByRole('button', { name: 'Videos', exact: true }).click()
  await page.getByRole('button', { name: 'Create Breakdown with second.webm' }).click()
  await expect(player(page)).toBeVisible()
  await page.getByLabel('Breakdown title').fill('Sunday class')
  await page.getByLabel('Breakdown title').press('Enter')
  await expect.poll(ana.names).toContain('Sunday class.breakdown')
  const created = ana.drive.files.find(file => file.name === 'Sunday class.breakdown')!
  expect((await ana.saved(created.id)).video).toMatchObject({ kind: 'drive', id: second.id })
})

test('a video is downloaded once, plays again after a reload and stops when access ends', async ({ page }) => {
  const ana = person('ana')
  await ana.saveVideo('class')
  await ana.save('first', lesson('First', 'class'))
  await ana.save('second', lesson('Second', 'class'))
  const downloads = countDownloads(page, 'class')
  await open(page, ana)
  await view(page, 'First')
  await expect(player(page)).toBeVisible()
  await page.reload()
  await expect(player(page)).toBeVisible()
  await home(page)
  await view(page, 'Second')
  await expect(player(page)).toBeVisible()
  expect(downloads()).toBe(1)

  ana.file('class').capabilities!.canDownload = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText(/Video download denied/)).toBeVisible()
  await expect(player(page)).toHaveCount(0)
  await expect(page.getByText('Stay low')).toBeVisible()
  ana.file('class').capabilities!.canDownload = true
  await page.getByRole('button', { name: 'Retry video' }).click()
  await expect(player(page)).toBeVisible()
  expect(downloads()).toBe(1)

  await home(page)
  await choose(page, 'Drive account', 'Clear video cache')
  await expect(page.getByText('Video cache cleared')).toBeVisible()
  await view(page, 'First')
  await expect(player(page)).toBeVisible()
  expect(downloads()).toBe(2)
})

test('a video that is missing, too large or interrupted leaves the notes usable', async ({ page }) => {
  const ana = person('ana')
  for (const id of ['large', 'class']) await ana.saveVideo(id)
  ana.file('large').size = '250000001'
  await ana.save('one', lesson('Gone', 'gone'))
  await ana.save('two', lesson('Large', 'large'))
  await ana.save('three', lesson('Interrupted', 'class'))
  const largeDownloads = countDownloads(page, 'large')
  let tries = 0
  await page.route('**/files/class?alt=media', route => ++tries === 1 ? route.abort() : route.fallback())
  await open(page, ana)
  await view(page, 'Gone')
  await expect(page.getByRole('button', { name: 'Authorize video' })).toBeVisible()
  await expect(page.getByText('Stay low')).toBeVisible()
  await home(page)

  await view(page, 'Large')
  await expect(page.getByText(/250 MB/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open video in Drive' })).toHaveAttribute('href', /large/)
  await expect(page.getByText('Stay low')).toBeVisible()
  expect(largeDownloads()).toBe(0)
  await home(page)

  await view(page, 'Interrupted')
  await expect(page.getByText('Stay low')).toBeVisible()
  await page.evaluate(() => {
    const full = { write() { throw new DOMException('Full', 'QuotaExceededError') } }
    Object.defineProperty(FileSystemFileHandle.prototype, 'createWritable', { value: async () => new WritableStream(full) })
  })
  await page.getByRole('button', { name: 'Retry video' }).click()
  await expect(page.getByText(/Browser storage full/)).toBeVisible()
  await page.getByRole('button', { name: 'Retry without caching' }).click()
  await expect(player(page)).toBeVisible()

  // A file that is too large is refused before anything is sent.
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByRole('button', { name: 'Change video' }).click()
  await page.evaluate(() => Object.defineProperty(File.prototype, 'size', { get: () => 250_000_001 }))
  await page.getByLabel('Upload video').setInputFiles({ ...practiceVideo, name: 'long.webm' })
  await dialog(page, 'Save video?').getByRole('button', { name: 'Save video' }).click()
  await expect(page.getByText(/Choose a smaller video/)).toBeVisible()
  expect(ana.drive.files.some(file => file.name === 'long.webm')).toBe(false)
})
