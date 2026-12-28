import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { connect, person, reader, useDrive } from './fakeGoogle'
import { expect, openWith, practiceVideo, test } from './fixtures'

const routine = makeBreakdown({
  title: 'Routine', song: 'Tennessee Whiskey', bpm: 96, description: 'For Tuesday',
  video: { kind: 'local', fileName: 'practice.webm' },
  patterns: [
    makeSegment({ title: 'Starter step', notes: '- Crawl\n- Collect', timestamp: 1 }),
    makeSegment({ title: 'Whip', leaders: 'Prep early', followers: 'Settle', timestamp: 2 }),
    makeSegment({ title: 'Anchor' }),
  ],
})

test('View mode follows the Video, and stepping through the Segments moves it', async ({ page }) => {
  await openWith(page, [routine], '#/breakdown/Routine')
  await page.getByLabel('Re-open Video').setInputFiles(practiceVideo)
  await page.getByRole('button', { name: 'Forward 5 seconds' }).click()
  await page.getByRole('button', { name: 'View', exact: true }).click()

  // It starts where the editor was.
  const state = (doing: string, number: number) => page.getByText(doing).filter({ hasText: `· ${number} of 3` })
  const shown = page.getByRole('article')
  await expect(page.getByText('Song: Tennessee Whiskey (96 BPM)')).toBeVisible()
  await expect(state('Paused', 2)).toBeVisible()
  await expect(shown).toContainText('Leaders')
  await expect(shown).toContainText('Prep early')

  await page.getByRole('button', { name: 'Next Segment' }).click()
  await expect(state('Browsing', 3)).toBeVisible()
  await expect(shown).toContainText('No notes for this Segment.')
  await page.keyboard.press('ArrowLeft')
  await expect(state('Paused', 2)).toBeVisible()
  await page.getByRole('navigation', { name: 'All Segments' }).getByRole('button', { name: '1' }).click()
  await expect(shown.getByRole('listitem')).toHaveText(['Crawl', 'Collect'])
  await page.getByRole('button', { name: 'Back to Video' }).click()
  await expect(shown).toContainText('Whip')
  await page.keyboard.press('ArrowLeft')
  await page.getByRole('button', { name: 'Play from here' }).click()
  await expect(state('Now playing', 1)).toBeVisible()
  await expect(page.getByText('Next: 2. Whip at 0:02')).toBeVisible()
  await expect(state('Now playing', 2)).toBeVisible()
  await expect(shown).toContainText('Whip')

  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Routine')
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(1.9)
})

test('a reader sees everything in View mode and can change nothing', async ({ page }) => {
  const ana = person('ana')
  Object.assign(await ana.save('routine', { ...routine, video: null }), reader)
  await useDrive(page, ana)
  await page.goto('#/drive/routine?edit=1')
  await connect(page, ana)

  await expect(page.getByRole('heading', { name: 'Routine', exact: true })).toBeVisible()
  await expect(page.getByText('View only')).toBeVisible()
  await expect(page.getByRole('article')).toContainText('Crawl')
  await page.getByRole('button', { name: 'Next Segment' }).click()
  await expect(page.getByRole('article')).toContainText('Prep early')
  await expect(page.getByRole('button', { name: /Edit|Save changes/ })).toHaveCount(0)
  await expect(page.getByRole('textbox')).toHaveCount(0)

  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.getByLabel('Actions for Routine.breakdown').click()
  await expect(page.getByRole('button', { name: /^(Open|Move to folder|Delete)$/ })).toHaveCount(0)
  await page.getByRole('button', { name: 'View mode' }).click()
  await expect(page.getByText('View only')).toBeVisible()
})
