import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/seed'
import { connect, expectSynced, person, reader, useDrive } from './fakeGoogle'
import { choose, downloadFrom, expect, practiceVideo, test, tile } from './fixtures'
import { readFile } from 'node:fs/promises'

const breakdown = makeBreakdown({
  title: 'Feedback', video: { kind: 'drive', id: 'class' }, patterns: [makeSegment({ title: 'Turn', leaders: 'Lead left', timestamp: 1 })],
})

/** Ben reads a teacher's Breakdown and video, which are shared with them. */
async function openFeedback(page: Page) {
  const ben = person('ben')
  await ben.saveVideo('class')
  await ben.save('feedback', breakdown)
  for (const id of ['class', 'feedback']) Object.assign(ben.file(id), reader)
  await useDrive(page, ben)
  await page.goto('#/drive/feedback')
  await connect(page, ben)
  await expect(page.locator('video')).toBeVisible()
  return ben
}

test('a reader makes a copy of their own, with the original video, a copy of it or none', async ({ page }) => {
  const ben = await openFeedback(page)
  const dialog = page.getByRole('dialog')
  const copy = async (video: string) => {
    await page.getByRole('button', { name: 'Save a copy' }).click()
    await dialog.getByLabel(video).check()
    await dialog.getByRole('button', { name: 'Save a copy to my Drive' }).click()
    await expect(dialog.getByRole('heading', { name: 'Copy saved' })).toBeVisible()
  }
  for (const video of ['Use the original video', 'Save without the video']) {
    await copy(video)
    await dialog.getByRole('button', { name: 'Close' }).click()
  }
  await copy('Copy the video too')
  await dialog.getByRole('button', { name: 'Open copy' }).click()
  await expect(page.locator('video')).toBeVisible()
  const own = ben.drive.files.filter(file => file.parents?.includes(ben.videos.id))
  expect(own).toHaveLength(1)
  const copies = ben.drive.files.filter(file => file.parents?.includes(ben.breakdowns.id))
  const videos = await Promise.all(copies.map(async file => (await ben.saved(file.id)).video))
  expect(videos).toMatchObject([{ id: 'class' }, null, { id: own[0].id }])

  // The copy is theirs to edit. The original stays as it was.
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByLabel('Breakdown title').fill('My notes')
  await page.getByLabel('Breakdown title').press('Enter')
  await expectSynced(page)
  expect(await ben.saved(copies[2].id)).toMatchObject({ title: 'My notes', patterns: [{ title: 'Turn', leaders: 'Lead left', timestamp: 1 }] })
  expect(await ben.saved('feedback')).toMatchObject({ title: 'Feedback', video: { id: 'class' } })

  // When the teacher takes the video back, only the copy that used it loses it.
  ben.file('class').capabilities = {}
  await page.goto('#/drive/' + copies[0].id)
  await expect(page.getByText(/Video download denied/)).toBeVisible()
  await expect(page.getByText('Lead left')).toBeVisible()
  await page.goto('#/drive/' + copies[2].id)
  await expect(page.locator('video')).toBeVisible()
})

test('a copy saved on this browser plays after Disconnect', async ({ page }) => {
  const ben = await openFeedback(page)
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel('This browser').check()
  const download = await downloadFrom(page, () => dialog.getByRole('button', { name: 'Save locally' }).click())
  expect(await readFile(await download.path())).toEqual(practiceVideo.buffer)
  await dialog.getByRole('button', { name: 'Open copy' }).click()
  await expect(page.getByText('class.webm · local playback')).toBeVisible()

  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await choose(page, 'Drive account', 'Disconnect')
  await tile(page, 'Feedback').getByRole('link').click()
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThan(0)

  // After a reload the downloaded file brings the video back.
  await page.reload()
  await page.getByLabel('Re-open video').setInputFiles(practiceVideo)
  await expect(page.locator('video')).toBeVisible()
  expect(ben.names()).toEqual([])
})
