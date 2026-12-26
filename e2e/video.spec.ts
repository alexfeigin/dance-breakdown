import type { Page } from '@playwright/test'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { installFakeYouTube } from './fakeYouTube'
import { anotherTab, chooseInMenu, expect, expectPatterns, expectSaved, openWith, pattern, practiceVideo, test } from './fixtures'

const player = (page: Page) => page.getByLabel('Video player')
const position = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)
const paused = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.paused)

/** A Breakdown in the editor, with its video open. */
async function openPractice(page: Page, times: Array<number | null>) {
  const names = ['Starter step', 'Whip', 'Anchor']
  const patterns = times.map((timestamp, i) => makePattern({ title: names[i], timestamp }))
  await openWith(page, [makeBreakdown({ title: 'Practice', patterns })], '#/breakdown/Practice')
  await page.locator('summary', { hasText: 'Add video' }).click()
  await page.getByLabel('Open a video from this device…').setInputFiles(practiceVideo)
  await expect(player(page).getByText('practice.webm · local playback')).toBeVisible()
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(0)
}

test('a video file plays, and a pattern plays once or loops', async ({ page }) => {
  await openPractice(page, [1, 1.5, 4])
  await page.getByLabel('Playback speed').selectOption('1.5×')
  await page.getByRole('button', { name: 'Mirror' }).click()
  await expect(page.getByRole('button', { name: 'Mirror' })).toHaveAttribute('aria-pressed', 'true')

  // Once: from its start until a moment into the next pattern.
  await page.getByRole('button', { name: '00:01.00' }).click()
  await expect(player(page).getByText('Playing 1. Starter step')).toBeVisible()
  await expect(player(page).getByText('Playing 1. Starter step')).toBeHidden()
  expect(await paused(page)).toBe(true)
  expect(await position(page)).toBeGreaterThan(2.5)

  // Looping: it is back at the start after having been past it.
  await (await pattern(page, 'Starter step')).getByRole('button', { name: 'Loop this pattern' }).click()
  await expect.poll(() => position(page), { intervals: [50] }).toBeGreaterThan(2)
  await expect.poll(() => position(page), { intervals: [50] }).toBeLessThan(1.5)
  await player(page).getByRole('button', { name: 'Stop loop' }).click()
  await page.keyboard.press('Space')
  await expect.poll(() => paused(page)).toBe(true)
  await player(page).getByRole('button', { name: 'Restart' }).click()
  await player(page).getByRole('button', { name: 'Forward 5 seconds' }).click()
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(5)

  await player(page).getByRole('button', { name: 'Remove video' }).click()
  await expect(player(page)).toHaveCount(0)
})

test('a YouTube link plays, and a pattern of it plays or loops', async ({ page }) => {
  await installFakeYouTube(page)
  const patterns = [makePattern({ title: 'Whip', timestamp: 10 }), makePattern({ title: 'Anchor', timestamp: 10.2 })]
  await openWith(page, [makeBreakdown({ title: 'Practice', patterns })], '#/breakdown/Practice')
  await page.locator('summary', { hasText: 'Add video' }).click()
  await page.getByLabel('YouTube link').fill('https://example.com/watch')
  await page.getByRole('button', { name: 'Load' }).click()
  await expect(page.getByText('That doesn’t look like a YouTube link.')).toBeVisible()
  await page.getByLabel('YouTube link').fill('https://youtu.be/dQw4w9WgXcQ')
  await page.getByRole('button', { name: 'Load' }).click()

  const screen = page.getByLabel('YouTube player')
  await expect(screen).toHaveText('dQw4w9WgXcQ paused at 0')
  await page.getByRole('button', { name: '00:10.00' }).click()
  await expect(screen).toHaveText('dQw4w9WgXcQ playing at 10')
  await expect(screen).toHaveText('dQw4w9WgXcQ paused at 11')
  await (await pattern(page, 'Whip')).getByRole('button', { name: 'Loop this pattern' }).click()
  await expect(screen).toHaveText('dQw4w9WgXcQ playing at 11')
  await expect(screen).toHaveText('dQw4w9WgXcQ playing at 10')
  await (await pattern(page, 'Whip')).getByRole('button', { name: 'Stop looping' }).click()
  await page.keyboard.press('Space')
  await expect(screen).toHaveText(/paused/)

  await expectSaved(page)
  await page.reload()
  await expect(page.getByRole('link', { name: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })).toBeVisible()
  await expect(screen).toHaveText('dQw4w9WgXcQ paused at 0')
})

test('Cuts are set while the video plays, skipped and undone', async ({ page }) => {
  await openPractice(page, [null, 3, null])
  await page.getByRole('button', { name: 'Cut times' }).click()
  const expectStep = (text: string) => expect(page.getByText(text, { exact: true })).toBeVisible()

  await expectStep('Beginning→1. Starter step')
  await expect.poll(() => position(page)).toBeGreaterThan(0.2)
  await page.keyboard.press('Enter')
  await expectStep('1. Starter step→2. Whip')
  await page.getByRole('button', { name: 'Undo the last cut' }).click()
  await expectStep('Beginning→1. Starter step')
  // A tap beside the video cuts too.
  await page.getByText(/^(Tap anywhere here|Press any key)/).first().click()
  await page.getByRole('button', { name: 'Skip' }).click()
  await expectStep('2. Whip→3. Anchor')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Space')
  await page.keyboard.press('Enter')

  // After the last pattern it is back in the editor.
  await expect(page.getByLabel('Breakdown title')).toBeVisible()
  await expect(page.getByRole('button', { name: '00:03.00' })).toBeVisible()
  const times = await page.getByRole('article').getByTitle('Play this pattern once').allTextContents()
  const [first, , last] = times.map(text => Number(text.trim().split(':')[1]))
  expect(first).toBeLessThan(3)
  expect(last).toBeGreaterThan(5)
})

test('a start time is typed, corrected and cleared', async ({ page }) => {
  await openPractice(page, [null, 2, 4])
  const first = await pattern(page, 'Starter step')
  const time = page.getByLabel('Video time (mm:ss.cc). Leave empty to clear.')

  await first.getByRole('button', { name: 'Add a video time' }).click()
  await time.fill('0:01.5')
  await time.press('Enter')
  await expect(first.getByRole('button', { name: '00:01.50' })).toBeVisible()
  await first.getByRole('button', { name: 'Edit time' }).click()
  await time.fill('soon')
  await time.press('Enter')
  await expect(first.getByRole('button', { name: '00:01.50' })).toBeVisible()
  await first.getByRole('button', { name: 'Edit time' }).click()
  await time.fill('3')
  await time.press('Escape')
  await expect(first.getByRole('button', { name: '00:01.50' })).toBeVisible()
  await first.getByRole('button', { name: 'Clear time' }).click()
  await expect(first.getByRole('button', { name: 'Add a video time' })).toBeVisible()

  await chooseInMenu(page.locator('.actions'), 'More', 'Clear all Cuts')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('button', { name: '00:04.00' })).toBeVisible()
  await chooseInMenu(page.locator('.actions'), 'More', 'Clear all Cuts')
  await page.getByRole('dialog').getByRole('button', { name: 'Clear all Cuts' }).click()
  await expect(page.getByRole('button', { name: 'Add a video time' })).toHaveCount(3)
  await expectPatterns(page, ['Starter step', 'Whip', 'Anchor'])
})

test('after a reload the video file is asked for again, and a file that is too large changes nothing', async ({ page }) => {
  await openPractice(page, [1])
  await expectSaved(page)
  await page.reload()
  await expect(page.getByText('This Breakdown uses practice.webm.')).toBeVisible()
  await page.getByLabel('Re-open video').setInputFiles(practiceVideo)
  await expect(page.locator('video')).toBeVisible()

  // Only the reported size matters, so the test needs no such file.
  await page.evaluate(() => Object.defineProperty(File.prototype, 'size', { get: () => 250_000_001 }))
  await page.locator('summary', { hasText: 'Video: local file' }).click()
  await page.getByLabel('Open a video from this device…').setInputFiles({ ...practiceVideo, name: 'long.webm' })
  await expect(page.getByRole('dialog', { name: 'Couldn’t add the video' })).toContainText('250 MB')
  await page.getByRole('dialog').getByRole('button').click()
  await expect(player(page).getByText('practice.webm · local playback')).toBeVisible()

  // Changing the patterns in another tab ends a Cut session, whose undo no longer fits.
  await page.getByRole('button', { name: 'Cut times' }).click()
  const other = await anotherTab(page, '#/breakdown/Practice')
  await other.getByRole('button', { name: '+ Add pattern at end' }).click()
  await expect(page.getByLabel('Breakdown title')).toBeVisible()
  await expectPatterns(page, ['Starter step', 'New pattern'])
})
