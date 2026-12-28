import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/seed'
import { choose, expect, expectSegments, expectSaved, openMenu, openWith, segment, practiceVideo, test } from './fixtures'

const player = (page: Page) => page.getByLabel('Video player')
const position = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)
const paused = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => video.paused)

/** Notes where the Video is in every frame it plays from now on. The result reads the positions so far, with a new list for each time it went back. */
async function recordPlayback(page: Page) {
  const played = await page.locator('video').evaluateHandle((video: HTMLVideoElement) => {
    const runs: number[][] = []
    let last = Infinity
    const note = () => {
      if (!video.paused) {
        if (video.currentTime < last) runs.push([])
        last = video.currentTime
        runs.at(-1)!.push(last)
      }
      if (video.isConnected) requestAnimationFrame(note)
    }
    note()
    return runs
  })
  return () => played.jsonValue()
}
/** Starter step starts at 1 and plays 1.25 seconds past the next Cut, at 1.5. A stop is noticed a moment late. */
function expectStarterStep(positions: number[]) {
  expect(Math.min(...positions)).toBeGreaterThan(0.95)
  expect(positions[0]).toBeLessThan(1.5)
  expect(Math.max(...positions)).toBeGreaterThan(2.6)
  expect(Math.max(...positions)).toBeLessThan(3.4)
}

/** A Breakdown in the editor, with its Video open. */
async function openPractice(page: Page, times: Array<number | null>) {
  const names = ['Starter step', 'Whip', 'Anchor']
  const segments = times.map((timestamp, i) => makeSegment({ title: names[i], timestamp }))
  await openWith(page, [makeBreakdown({ title: 'Practice', patterns: segments })], '#/breakdown/Practice')
  await openMenu(page, 'Add Video')
  await page.getByLabel('Open a Video from this device…').setInputFiles(practiceVideo)
  await expect(player(page).getByText('practice.webm · local playback')).toBeVisible()
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(0)
}

test('a video file plays, and a Segment plays once or loops', async ({ page }) => {
  await openPractice(page, [1, 1.5, 4])
  await page.getByLabel('Playback speed').selectOption('1.5×')
  await page.getByRole('button', { name: 'Mirror' }).click()
  await expect(page.getByRole('button', { name: 'Mirror' })).toHaveAttribute('aria-pressed', 'true')

  // Once: from its start until a moment into the next Segment.
  const once = await recordPlayback(page)
  await page.getByRole('button', { name: '00:01.00' }).click()
  await expect(player(page).getByText('Playing 1. Starter step')).toBeVisible()
  await expect(player(page).getByText('Playing 1. Starter step')).toBeHidden()
  expect(await paused(page)).toBe(true)
  const runs = await once()
  expect(runs).toHaveLength(1)
  expectStarterStep(runs[0])

  // Looping: the same part again and again, each time from its start.
  const starter = await segment(page, 'Starter step')
  const looped = await recordPlayback(page)
  await starter.getByRole('button', { name: 'Loop this Segment' }).click()
  await expect.poll(async () => (await looped()).length).toBeGreaterThan(2)
  for (const run of (await looped()).slice(0, 2)) expectStarterStep(run)
  await player(page).getByRole('button', { name: 'Stop loop' }).click()
  await starter.getByRole('button', { name: 'Loop this Segment' }).click()
  await starter.getByRole('button', { name: 'Stop looping' }).click()
  await expect(player(page).getByText('Looping 1. Starter step')).toBeHidden()

  // Jumping somewhere else in the Video ends the loop too, also right after it began.
  await starter.getByRole('button', { name: 'Loop this Segment' }).click()
  await expect(player(page).getByText('Looping 1. Starter step')).toBeVisible()
  await player(page).getByRole('button', { name: 'Forward 5 seconds' }).click()
  await expect(player(page).getByText('Looping 1. Starter step')).toBeHidden()
  // Space pauses and plays. Near the start, so that the Video can't have stopped by itself.
  await player(page).getByRole('button', { name: 'Restart' }).click()
  await page.keyboard.press('Space')
  await expect.poll(() => paused(page)).toBe(true)
  expect(await position(page)).toBeLessThan(3)
  await page.keyboard.press('Space')
  await expect.poll(() => paused(page)).toBe(false)
  await player(page).getByRole('button', { name: 'Forward 5 seconds' }).click()
  await expect.poll(() => position(page)).toBeGreaterThanOrEqual(5)

  await player(page).getByRole('button', { name: 'Remove Video' }).click()
  await expect(player(page)).toHaveCount(0)
})

test('Cuts are set while the Video plays, skipped and undone', async ({ page }) => {
  await openPractice(page, [null, 3, null])
  await page.getByRole('button', { name: 'Cut times' }).click()
  const expectStep = (text: string) => expect(page.getByText(text, { exact: true })).toBeVisible()

  await expectStep('Beginning→1. Starter step')
  await expect.poll(() => position(page)).toBeGreaterThan(0.2)
  await page.keyboard.press('Enter')
  await expectStep('1. Starter step→2. Whip')
  await page.getByRole('button', { name: 'Undo the last Cut' }).click()
  await expectStep('Beginning→1. Starter step')
  // A tap beside the Video cuts too.
  await page.getByText(/^(Tap anywhere here|Press any key)/).first().click()
  await page.getByRole('button', { name: 'Skip' }).click()
  await expectStep('2. Whip→3. Anchor')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Space')
  await page.keyboard.press('Enter')

  // After the last Segment it is back in the editor.
  await expect(page.getByLabel('Breakdown title')).toBeVisible()
  await expect(page.getByRole('button', { name: '00:03.00' })).toBeVisible()
  const times = await page.getByRole('article').getByTitle('Play this Segment once').allTextContents()
  const [first, , last] = times.map(text => Number(text.trim().split(':')[1]))
  expect(first).toBeLessThan(3)
  expect(last).toBeGreaterThan(5)
})

test('a start time is typed, corrected and cleared', async ({ page }) => {
  await openPractice(page, [null, 2, 4])
  const first = await segment(page, 'Starter step')
  const time = page.getByLabel('Video time (mm:ss.cc). Leave empty to clear.')

  await first.getByRole('button', { name: 'Add a Video time' }).click()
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
  await expect(first.getByRole('button', { name: 'Add a Video time' })).toBeVisible()

  await choose(page, 'More', 'Clear all Cuts')
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByRole('button', { name: '00:04.00' })).toBeVisible()
  await choose(page, 'More', 'Clear all Cuts')
  await page.getByRole('dialog').getByRole('button', { name: 'Clear all Cuts' }).click()
  await expect(page.getByRole('button', { name: 'Add a Video time' })).toHaveCount(3)
  await expectSegments(page, ['Starter step', 'Whip', 'Anchor'])
})

test('after a reload the video file is asked for again, and a file that is too large changes nothing', async ({ page }) => {
  await openPractice(page, [1])
  await expectSaved(page)
  await page.reload()
  await expect(page.getByText('This Breakdown uses practice.webm.')).toBeVisible()
  await page.getByLabel('Re-open Video').setInputFiles(practiceVideo)
  await expect(page.locator('video')).toBeVisible()

  // Only the reported size matters, so the test needs no such file.
  await page.evaluate(() => Object.defineProperty(File.prototype, 'size', { get: () => 250_000_001 }))
  await openMenu(page, 'Video: local file')
  await page.getByLabel('Open a Video from this device…').setInputFiles({ ...practiceVideo, name: 'long.webm' })
  await expect(page.getByRole('dialog', { name: 'Couldn’t add the Video' })).toContainText('250 MB')
  await page.getByRole('dialog').getByRole('button').click()
  await expect(player(page).getByText('practice.webm · local playback')).toBeVisible()
})
