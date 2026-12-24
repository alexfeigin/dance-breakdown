import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openMenu, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'
import { readDocument } from '../src/lib/driveDocuments'

/** A student opens a teacher's Breakdown and recording, both shared as Viewer. */
async function open(page: Page, linked = true) {
  const student = account('student', 'student@example.test')
  const { drive } = student
  const signal = new AbortController().signal
  const plan = makeBreakdown({
    title: 'Feedback', song: 'Song', bpm: 88, video: linked ? { kind: 'drive', id: 'clip' } : null,
    patterns: [makePattern({ title: 'Turn', notes: 'Step', leaders: 'Lead left', followers: 'Follow right', timestamp: 1 })],
  })
  const clip = await drive.upload({ id: 'clip', create: { parent: 'teacher', name: 'Class.webm' },
    data: new Blob([new Uint8Array(await readFile('e2e/practice.webm'))], { type: 'video/webm' }) }, signal)
  const doc = await drive.upload({ id: 'feedback', create: { parent: 'teacher', name: 'Feedback.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) }, signal)
  for (const file of [doc, clip]) {
    Object.assign(file, { ownedByMe: false, shared: true, capabilities: { canCopy: true, canDownload: true } })
    drive.grants.set(file.id, [{ id: 'student', type: 'user', role: 'reader', emailAddress: 'student@example.test' }])
  }
  const source = async () => [structuredClone([doc, clip, [...drive.grants]]), await drive.contents.get('feedback')!.text()]
  const before = await source()
  let downloads = 0
  page.on('request', request => { if (/\/files\/[^/]+\?alt=media/.test(request.url()) && !request.url().includes('feedback')) downloads++ })
  await fakeDriveApi(page, { student })
  await page.goto('/#/drive/feedback')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'student', expiresIn: 3600 })
  await expect(page.getByText('View only')).toBeVisible()
  if (linked) await expect(page.locator('video')).toBeVisible()
  const inFolder = (name: string) => {
    const folder = drive.files.find(file => file.name === name)!
    return drive.files.filter(file => file.parents?.includes(folder.id))
  }
  return { student, drive, doc, clip, plan, before, source, downloads: () => downloads,
    copies: () => inFolder('Breakdowns'), videos: () => inFolder('Videos'), dialog: page.getByRole('dialog') }
}

const seeks = (page: Page) => page.locator('video').evaluate((video: HTMLVideoElement) => new Promise<boolean>(resolve => {
  video.onseeked = () => resolve(true)
  video.onerror = () => resolve(false)
  video.currentTime = 3
}))

test('a reader reuses the recording in one copy, duplicates it in another, and only the first breaks', async ({ page }) => {
  const { drive, clip, before, source, copies, videos, dialog } = await open(page)
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await expect(dialog.getByLabel(/Use the original video/)).toBeChecked()
  await expect(dialog.getByText(/loses the video if they delete it or remove your access/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Save a copy to my Drive' }).click()
  await expect(dialog.getByText(/depends on someone else’s video/)).toBeVisible()
  expect(videos()).toEqual([])
  await dialog.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel(/Copy the video too/).check()
  await expect(dialog.getByText(/Uses 7 kB of Drive storage in student@example.test/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Save a copy to my Drive' }).click()
  await expect(dialog.getByText(/own video is in your Videos folder/)).toBeVisible()
  expect(videos()).toHaveLength(1)
  expect(copies()).toHaveLength(2)
  expect(await source()).toEqual(before)

  await dialog.getByRole('button', { name: 'Open copy' }).click()
  await expect(page.getByRole('heading', { name: 'Feedback (copy)' })).toBeVisible()
  await page.getByText('Edit breakdown').click()
  await page.getByLabel('Breakdown title').fill('My notes')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  await expect.poll(async () => readDocument(await drive.contents.get(copies()[1].id)!.text()).title).toBe('My notes')
  expect(await source()).toEqual(before)

  clip.capabilities = {}
  await page.goto('/#/drive/' + copies()[0].id)
  await expect(page.getByText(/Video download denied/)).toBeVisible()
  await expect(page.getByText('Lead left')).toBeVisible()
  await page.goto('/#/drive/' + copies()[1].id)
  await expect(page.locator('video')).toBeVisible()
})

test('a local copy reuses downloaded bytes, outlives Disconnect and asks for the file only after a reload', async ({ page }) => {
  const { before, source, downloads, dialog, drive } = await open(page)
  expect(downloads()).toBe(1)
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel(/This browser/).check()
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Save locally' }).click()
  const saved = await download
  expect(saved.suggestedFilename()).toBe('Class.webm')
  expect(await readFile((await saved.path())!)).toEqual(await readFile('e2e/practice.webm'))
  await expect(dialog.getByText(/after a reload you’ll need to re-open it/)).toBeVisible()
  expect(downloads()).toBe(1)
  await dialog.getByRole('button', { name: 'Open copy' }).click()
  await expect(page.getByText('Class.webm · local playback')).toBeVisible()

  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await page.locator('.card-link').filter({ hasText: 'Feedback' }).click()
  await page.getByRole('button', { name: 'Edit breakdown' }).click()
  expect(await seeks(page)).toBe(true)
  await page.getByLabel('Breakdown title').fill('My notes')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByText('Saved on this browser')).toBeVisible()

  await page.route('https://www.googleapis.com/**', route => route.abort())
  await page.reload()
  await expect(page.getByText('it needs to be re-opened after a reload', { exact: false })).toBeVisible()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('My notes')
  await page.getByLabel('Re-open video').setInputFiles('e2e/practice.webm')
  expect(await seeks(page)).toBe(true)
  expect(await source()).toEqual(before)
  expect(drive.contents.size).toBe(2)
})

test('reset clears the cached bytes a local copy was playing', async ({ page }) => {
  const { dialog } = await open(page)
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel(/This browser/).check()
  await dialog.getByRole('button', { name: 'Save locally' }).click()
  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await openMenu(page, 'Backup')
  await page.getByRole('button', { name: /Reset local data/ }).click()
  const reloaded = page.waitForEvent('load')
  await dialog.getByRole('button', { name: 'Reset local data' }).click()
  await reloaded
  expect(await page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('drive-videos', { create: true })
    const names = []
    for await (const handle of dir.values()) names.push(handle.name)
    return names.length
  })).toBe(0)
})

test('restrictions are explained and leaving the video out takes an explicit choice', async ({ page }) => {
  const { doc, clip, dialog, copies } = await open(page)
  doc.capabilities = { canDownload: true }
  clip.capabilities = {}
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await expect(dialog.getByText(/doesn’t allow you to copy this Breakdown/)).toBeVisible()
  await expect(dialog.getByLabel(/My Drive/)).toBeDisabled()
  await expect(dialog.getByLabel(/Download the video/)).toBeDisabled()
  const save = dialog.getByRole('button', { name: 'Save locally' })
  await expect(save).toBeDisabled()
  await dialog.getByLabel(/Save without the video/).check()
  await save.click()
  await expect(dialog.getByText('Copy saved in this browser.', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Open copy' }).click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Feedback')
  expect(copies()).toEqual([])
})

test('a document without a recording needs no video choice', async ({ page }) => {
  const { dialog, copies, videos } = await open(page, false)
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await expect(dialog.getByText('Save to', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('radio')).toHaveCount(2)
  await dialog.getByRole('button', { name: 'Save a copy to my Drive' }).click()
  await expect(dialog.getByText('Copy saved to student@example.test.', { exact: true })).toBeVisible()
  expect(copies()).toHaveLength(1)
  expect(videos()).toEqual([])
})

test('a stopped video copy and a changed size are reported, and retrying makes one copy', async ({ page }) => {
  const { drive, clip, dialog, copies, videos } = await open(page)
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel(/Copy the video too/).check()
  const size = clip.size
  clip.size = '48000000'
  const save = dialog.getByRole('button', { name: 'Save a copy to my Drive' })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('changed in Drive')
  // A review never moves the user to another choice.
  await expect(dialog.getByLabel(/Copy the video too \(48 MB\)/)).toBeChecked()
  clip.size = size
  const checkAgain = dialog.getByRole('button', { name: 'Check again' })
  await checkAgain.click()
  await expect(dialog.getByLabel(/Copy the video too \(7 kB\)/)).toBeChecked()

  // A choice Drive stops allowing is cleared, not replaced.
  clip.capabilities = { canDownload: true }
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('doesn’t allow you to copy this video')
  await checkAgain.click()
  await expect(dialog.getByLabel(/Copy the video too/)).toBeDisabled()
  await expect(dialog.getByLabel(/Use the original video/)).not.toBeChecked()
  await expect(save).toBeDisabled()
  clip.capabilities = { canCopy: true, canDownload: true }

  await dialog.getByRole('button', { name: 'Close' }).click()
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel(/Copy the video too/).check()

  // Drive finishes the copy, but its answer never arrives before the user stops.
  let arrived!: () => void
  const copied = new Promise<void>(resolve => { arrived = resolve })
  await page.route('**/files/clip/copy?**', async route => {
    const { id, name, parents } = route.request().postDataJSON()
    await drive.copy({ id: 'clip' }, { id, name, parent: parents[0] }, new AbortController().signal)
    arrived()
  }, { times: 1 })
  await save.click()
  await copied
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Retry to continue the same copy')
  expect(copies()).toEqual([])
  await save.click()
  await expect(dialog.getByText(/own video is in your Videos folder/)).toBeVisible()
  expect(videos()).toHaveLength(1)
  expect(copies()).toHaveLength(1)
})

test('a video copy moved out of Videos is kept, and the message says where it is', async ({ page }) => {
  const { dialog, copies, videos } = await open(page)
  await page.route('https://www.googleapis.com/upload/drive/v3/files?**', route => route.abort(), { times: 1 })
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel(/Copy the video too/).check()
  const save = dialog.getByRole('button', { name: 'Save a copy to my Drive' })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('is in your Videos folder')
  videos()[0].parents = ['archive']
  await save.click()
  await expect(dialog.getByRole('status')).toContainText('Its own video is in another folder in your Drive.')
  expect(videos()).toEqual([])
  expect(copies()).toHaveLength(1)
})

test('a copy that landed without an answer is named before another choice makes a second one', async ({ page }) => {
  const { drive, dialog, copies, videos } = await open(page)
  await page.route('https://www.googleapis.com/upload/drive/v3/files?**', async route => {
    const { id, name, parents } = route.request().postDataJSON()
    const session = 'https://www.googleapis.com/session/' + id
    await page.route(session, async put => {
      await drive.upload({ id, create: { name, parent: parents[0] },
        data: new Blob([put.request().postData()!], { type: 'application/json' }) }, new AbortController().signal)
      await put.abort()
    }, { times: 1 })
    await route.fulfill({ status: 200, headers: { Location: session, 'Access-Control-Expose-Headers': 'Location' } })
  }, { times: 1 })
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await dialog.getByLabel(/Copy the video too/).check()
  const save = dialog.getByRole('button', { name: 'Save a copy to my Drive' })
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('video copy finished')
  await dialog.getByLabel(/Use the original video/).check()
  await save.click()
  await expect(dialog.getByRole('alert')).toContainText('An earlier copy did reach your Drive as “Feedback (copy).breakdown”')
  expect(copies()).toHaveLength(1)
  await save.click()
  await expect(dialog.getByText(/depends on someone else’s video/)).toBeVisible()
  expect(copies()).toHaveLength(2)
  expect(videos()).toHaveLength(1)
  await dialog.getByRole('button', { name: 'Close' }).click()
  await page.getByText('All Breakdowns').click()
  await expect(page.locator('.drive .card-link').filter({ hasText: 'Feedback (copy)' })).toHaveCount(2)
})
