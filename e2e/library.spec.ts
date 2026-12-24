import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openMenu, seedStorage, test, downloadFrom, readDownload } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'
import { readDocument } from '../src/lib/driveDocuments'

const sample = () => makeBreakdown({
  title: 'Routine', patterns: [
    makePattern({ title: 'First', notes: 'Notes', leaders: 'Left', followers: 'Right', timestamp: 1 }),
    makePattern({ title: 'Second', timestamp: 2 }),
  ],
})

async function connect(page: Page, plan = sample()) {
  const owner = account('owner', 'owner@example.test')
  const { drive } = owner
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  const nested = drive.seedFolder(videos.id, 'Practice', true)
  const signal = new AbortController().signal
  const doc = await drive.upload({ id: 'doc', create: { parent: docs.id, name: 'Routine.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) }, signal)
  const video = await drive.upload({ id: 'movie', create: { parent: nested.id, name: 'Dance.webm' },
    data: new Blob([new Uint8Array(await readFile('e2e/practice.webm'))], { type: 'video/webm' }) }, signal)
  await fakeDriveApi(page, { owner, other: account('other', 'other@example.test') })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
  await expect(page.locator('.card-link h2')).toHaveText('Routine')
  return { owner, drive, doc, video, plan }
}

test('browse, create, move and reopen a renamed document, then switch accounts', async ({ page }) => {
  const { doc } = await connect(page)
  await page.locator('.drive').getByRole('button', { name: 'New folder' }).click()
  await expect(page.getByLabel('Folder name')).toBeFocused()
  await page.getByLabel('Folder name').fill('Lessons')
  await page.getByText('Create folder').click()
  await page.getByLabel('Actions for Routine.breakdown').click()
  await page.getByRole('button', { name: 'Move to folder' }).click()
  await page.getByText('Lessons', { exact: true }).click()
  await page.getByText('Move here').click()
  await expect(page.locator('.card-link h2')).toHaveText('Routine')
  doc.name = 'Renamed.breakdown'
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.locator('.filename')).toHaveText(doc.name)
  await page.locator('.card-link').click()
  await expect(page.getByText('Edit Breakdown')).toBeVisible()
  await page.getByText('All Breakdowns').click()
  await expect(page.getByRole('button', { name: 'Recent on Drive' })).toBeVisible()
  await expect(page.locator('.card-link h2')).toHaveText('Routine')
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, { token: 'other', expiresIn: 3600 })
  await expect(page.getByText('other@example.test')).toBeVisible()
  await expect(page.getByText(/Renamed|Routine|Lessons/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Recent on Drive' })).toHaveCount(0)
})

async function retime(page: Page) {
  await openMenu(page, 'More')
  await expect(page.getByRole('button', { name: 'Copy Breakdown', exact: true })).toBeVisible()
  await page.getByText('Clear all Cuts').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Clear all Cuts' }).click()
  await expect(page.getByText('00:01.00')).toHaveCount(0)
  await page.getByText('Cut times').click()
  await page.getByText('Skip').click()
  await page.getByLabel('Undo the last cut').click()
  await expect(page.locator('.zone .to')).toHaveText('1. First')
  await page.locator('.zone').click()
  await page.getByText('Skip').click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Routine')
}

test('clear and retime a local video without losing annotations', async ({ page }) => {
  const plan = sample()
  await seedStorage(page, { plans: [{ ...plan, video: { kind: 'local', fileName: 'practice.webm' } }] })
  await page.goto('')
  await page.locator('.card-link').click()
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByLabel('Re-open video').setInputFiles('e2e/practice.webm')
  await retime(page)
  await openMenu(page, 'More')
  const backup = await downloadFrom(page, () => page.getByText('Export Breakdown file (.json)').click())
  const saved = JSON.parse(await readDownload(backup)).plans[0]
  expect(saved.patterns[0].timestamp).toBeLessThan(1)
  expect(saved.patterns).toEqual([{ ...plan.patterns[0], timestamp: expect.any(Number) }, { ...plan.patterns[1], timestamp: null }])
  expect(saved.video.fileName).toBe('practice.webm')
})

test('attach from nested Videos, retime, detach, keep, relink and delete with separate trash consent', async ({ page }) => {
  const { drive, doc, video, plan } = await connect(page)
  const dialog = page.getByRole('dialog')
  await page.locator('.card-link').click()
  await page.getByText('Edit Breakdown').click()
  async function attach() {
    await page.getByText('Add video').click()
    await page.getByText('Practice', { exact: true }).click()
    await page.getByText('Dance.webm', { exact: true }).click()
    await dialog.getByRole('button', { name: 'Save video' }).click()
    await expect(page.locator('video')).toBeVisible()
    await expect(page.getByText('Change video')).toBeEnabled()
  }
  await attach()
  await retime(page)
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  await page.getByText('Change video').click()
  await page.getByText('Detach video').click()
  await dialog.getByRole('button', { name: 'Detach video' }).click()
  await expect(dialog).toContainText('Dance.webm')
  await expect(dialog).toContainText('(7 kB)')
  await dialog.getByRole('button', { name: 'Keep video' }).click()
  expect(video.trashed).toBeFalsy()
  const saved = readDocument(await drive.contents.get(doc.id)!.text())
  expect(saved.video).toBeNull()
  expect(saved.patterns[0].timestamp).toBeLessThan(1)
  expect(saved.patterns).toEqual([{ ...plan.patterns[0], timestamp: expect.any(Number) }, { ...plan.patterns[1], timestamp: null }])
  await attach()
  await openMenu(page, 'More')
  await page.getByText('Delete Breakdown', { exact: true }).click()
  await dialog.getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(dialog).toContainText('outside the visible workspace')
  expect(doc.trashed).toBe(true)
  expect(video.trashed).toBeFalsy()
  await dialog.getByText('Move to trash').click()
  await expect(page.getByText('No files in your Drive folder', { exact: false })).toBeVisible()
  expect(video.trashed).toBe(true)
})

test('a recent link waits for live access and hides revoked content', async ({ page }) => {
  const { owner, doc } = await connect(page)
  await page.locator('.card-link').click()
  await expect(page.getByText('Edit Breakdown')).toBeVisible()
  await page.getByText('All Breakdowns').click()
  await page.getByRole('button', { name: 'Recent on Drive' }).click()
  const recent = page.locator('.recents').getByRole('link', { name: 'Routine.breakdown', exact: true })
  await expect(recent).toBeVisible()
  // The list on screen is outdated until Drive answers.
  const release = hold(owner)
  doc.capabilities!.canDownload = false
  await recent.click()
  release()
  await expect(page.getByText(/Download denied/)).toBeVisible()
  await expect(page.getByText('Edit Breakdown')).toHaveCount(0)
  await expect(page.getByText('Routine')).toHaveCount(0)
  await page.getByText('All Breakdowns').click()
  await expect(page.getByRole('button', { name: 'Recent on Drive' })).toHaveCount(0)
})

test('upload a replacement and report failed trash separately from the confirmed change', async ({ page }) => {
  const { drive, doc, video, plan } = await connect(page)
  const dialog = page.getByRole('dialog')
  await page.locator('.card-link').click()
  await page.getByText('Edit Breakdown').click()
  await page.getByText('Add video').click()
  await page.getByText('Practice', { exact: true }).click()
  await page.getByText('Dance.webm', { exact: true }).click()
  await dialog.getByRole('button', { name: 'Save video' }).click()
  await page.getByText('Change video').click()
  await page.getByLabel('Upload video').setInputFiles({ name: 'practice.webm', mimeType: 'video/webm', buffer: await readFile('e2e/practice.webm') })
  await dialog.getByRole('button', { name: 'Save video' }).click()
  await expect(dialog).toContainText('Dance.webm')
  drive.writable = false
  await dialog.getByText('Move to trash').click()
  await expect(page.getByText(/Video change saved. Could not confirm moving the video/)).toBeVisible()
  expect(video.trashed).toBeFalsy()
  const saved = readDocument(await drive.contents.get(doc.id)!.text())
  expect(saved.patterns).toEqual(plan.patterns)
  expect(saved.video).toMatchObject({ id: drive.files.find(file => file.name === 'practice.webm')!.id })
})

test('a slow root preview cannot delay or populate a nested folder', async ({ page }) => {
  const { drive, doc } = await connect(page)
  const folder = drive.seedFolder(doc.parents![0], 'Course', true)
  const nested = drive.seedFolder(folder.id, 'Week one', true)
  const signal = new AbortController().signal
  for (const id of ['slow', 'nested', 'denied']) {
    const data = new Blob([JSON.stringify(exportBreakdown({ ...sample(), title: id + ' title' }))], { type: 'application/json' })
    const file = await drive.upload({ id, create: { parent: id === 'slow' ? doc.parents![0] : nested.id, name: id + '.breakdown' }, data }, signal)
    if (id === 'denied') file.capabilities!.canDownload = false
  }
  const download = drive.download.bind(drive)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  drive.download = async (ref, signal) => {
    if (ref.id === 'slow') await gate
    return download(ref, signal)
  }
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.locator('.card-link h2')).toHaveText(['Routine', 'slow.breakdown'])
  await page.getByText('Course', { exact: true }).click()
  await page.getByText('Week one', { exact: true }).click()
  await expect(page.locator('.card-link h2')).toHaveText(['nested title', 'denied.breakdown'])
  const response = page.waitForResponse(r => r.url().includes('/files/slow?alt=media'))
  release()
  await response
  await expect(page.locator('.card-link h2')).toHaveText(['nested title', 'denied.breakdown'])
  await page.getByRole('navigation', { name: 'Drive folders' }).getByText('Breakdowns').click()
  await expect(page.locator('.card-link h2')).toHaveText(['Routine', 'slow title'])
})

test('video selection is dismissible and leaves the Breakdown untouched', async ({ page }) => {
  const { drive, doc } = await connect(page)
  const original = drive.contents.get(doc.id)
  await page.locator('.card-link').click()
  await page.getByText('Edit Breakdown').click()
  await expect(page.getByRole('button', { name: 'Delete Breakdown' })).toHaveCount(0)
  const add = page.getByRole('button', { name: 'Add video' })
  await add.click()
  const dialog = page.getByRole('dialog', { name: 'Add video' })
  await expect(dialog.getByText('Upload video')).toBeVisible()
  await expect(dialog.getByText('Browse Drive')).toBeVisible()
  await expect(dialog.getByText('Practice', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(add).toBeFocused()
  expect(drive.contents.get(doc.id)).toBe(original)
})

test('Drive thumbnail loads without a video download, falls back on failure and clears on account change', async ({ page }) => {
  const { video } = await connect(page)
  const origin = 'https://lh3.googleusercontent.com'
  video.thumbnailLink = origin + '/test-preview'
  const requests: string[] = []
  const downloads: string[] = []
  page.on('request', request => {
    if (request.url().includes('/files/movie?alt=media')) downloads.push(request.url())
  })
  await page.route(origin + '/**', route => {
    const request = route.request()
    requests.push(request.url())
    expect(request.headers().authorization).toBeUndefined()
    expect(request.headers().referer).toBeUndefined()
    if (request.url().endsWith('expired')) return route.fulfill({ status: 403 })
    return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="green"/></svg>' })
  })
  await page.getByRole('button', { name: 'Videos', exact: true }).click()
  await page.getByText('Practice', { exact: true }).click()
  const preview = page.locator('.thumbnail img')
  await expect.poll(() => preview.evaluateAll(images => images.map(img => (img as HTMLImageElement).naturalWidth))).toEqual([160])
  video.thumbnailLink = origin + '/expired'
  const refresh = page.getByRole('button', { name: 'Refresh' })
  await refresh.click()
  await expect(page.locator('.thumbnail svg')).toBeVisible()
  await expect(page.getByText('Dance.webm')).toBeVisible()
  video.thumbnailLink = origin + '/new'
  await refresh.click()
  await expect(preview).toHaveAttribute('src', video.thumbnailLink)
  await expect.poll(() => requests.length).toBe(3)
  video.capabilities!.canDownload = false
  await refresh.click()
  await expect(preview).toHaveCount(0)
  expect(requests).toEqual([origin + '/test-preview', origin + '/expired', origin + '/new'])
  video.capabilities!.canDownload = true
  await refresh.click()
  await expect(preview).toBeVisible()
  await page.getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await page.locator('.card-link').click()
  await page.getByText('Edit Breakdown').click()
  await page.getByRole('button', { name: 'Add video' }).click()
  await page.getByText('Practice', { exact: true }).click()
  await expect(page.getByRole('dialog').locator('.thumbnail img')).toHaveAttribute('src', video.thumbnailLink)
  await page.keyboard.press('Escape')
  await page.getByText('All Breakdowns').click()
  await page.getByRole('button', { name: 'Videos', exact: true }).click()
  await page.getByText('Practice', { exact: true }).click()
  await expect(preview).toBeVisible()
  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(page, { token: 'other', expiresIn: 3600 })
  await expect(page.getByText('other@example.test')).toBeVisible()
  await expect(preview).toHaveCount(0)
  await expect(page.getByText('Dance.webm')).toHaveCount(0)
  expect(downloads).toEqual([])
})

test('browsing Videos keeps the five-minute refresh on the last Breakdowns folder', async ({ page }) => {
  await page.clock.install()
  const { drive, doc, plan } = await connect(page)
  const reads: string[] = []
  page.on('request', request => {
    if (request.url().includes('/files/doc?alt=media')) reads.push(request.url())
  })
  await page.getByRole('button', { name: 'Videos', exact: true }).click()
  await page.getByText('Practice', { exact: true }).click()
  await expect(page.getByText('Dance.webm')).toBeVisible()
  await drive.upload({ id: doc.id, data: new Blob([JSON.stringify(exportBreakdown({ ...plan, title: 'Updated' }))],
    { type: 'application/json' }) }, new AbortController().signal)
  await page.clock.fastForward('05:01')
  await expect.poll(() => reads.length).toBe(1)
  await page.getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await expect(page.locator('.card-link h2')).toHaveText('Updated')
})

test('an owner moves a video out of a shared folder after a notice that does not block', async ({ page }) => {
  const { drive, video } = await connect(page)
  const practice = drive.files.find(file => file.name === 'Practice')!
  practice.shared = true
  await page.getByRole('button', { name: 'Videos', exact: true }).click()
  await page.getByText('Practice', { exact: true }).click()
  await page.getByLabel('Actions for Dance.webm').click()
  await page.getByRole('button', { name: 'Move to folder' }).click()
  await expect(page.getByText(/try to keep access|may lose access/)).toHaveCount(0)
  await page.getByRole('navigation', { name: 'Drive folders' }).getByRole('button', { name: 'Videos' }).click()
  const notice = page.getByRole('status').filter({ hasText: 'try to keep access' })
  await expect(notice).toContainText('through “Practice”')
  await expect(notice).toContainText('flag any access we can’t confirm')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const list = drive.list.bind(drive)
  drive.list = async (...args) => {
    await gate
    return list(...args)
  }
  await page.getByText('Move here').click()
  try {
    await expect(page.getByText('Move here')).toHaveCount(0)
    await expect(page.getByText('Dance.webm', { exact: true })).toBeVisible()
    video.name = 'Renamed.webm'
  } finally { release() }
  await expect(page.getByText('Renamed.webm')).toBeVisible()
  await expect(page.getByText('Dance.webm')).toHaveCount(0)
  expect(video.parents).toEqual([practice.parents![0]])
})

test('a linked video 404 leaves notes and access recovery without Reconnect', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'missing' }
  await connect(page, plan)
  await page.locator('.drive .card-link').click()
  await expect(page.getByText(/File missing or inaccessible/)).toBeVisible()
  await expect(page.getByText('Left', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: /request access/i })).toHaveAttribute('href', /missing/)
  await expect(page.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
})

test('two Breakdowns share verified video across reload, denial, corruption and eviction', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'movie' }
  const { drive, doc, video } = await connect(page, plan)
  const signal = new AbortController().signal
  await drive.upload({ id: 'second', create: { parent: doc.parents![0], name: 'Second.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown({ ...plan, title: 'Another' }))], { type: 'application/json' }) }, signal)
  let downloads = 0
  page.on('request', request => {
    if (request.url().includes('/files/movie?alt=media')) downloads++
  })
  const home = page.getByText('All Breakdowns')
  const player = page.locator('video')
  async function play(count: number) {
    await expect(player).toBeVisible()
    expect(downloads).toBe(count)
    await home.click()
  }
  await page.locator('.drive .card-link').click()
  await play(1)
  video.name = 'Renamed.webm'
  await page.reload()
  const second = page.locator('.drive .card-link').filter({ hasText: 'Another' })
  await second.click()
  await play(1)
  video.capabilities!.canDownload = false
  await second.click()
  await expect(page.getByText(/Video download denied/)).toBeVisible()
  await expect(page.getByText('Left', { exact: true })).toBeVisible()
  await expect(player).toHaveCount(0)
  expect(downloads).toBe(1)
  video.capabilities!.canDownload = true
  await page.getByText('Retry video', { exact: true }).click()
  await play(1)

  for (const damage of ['same size', 'partial', 'evict']) {
    await page.evaluate(async damage => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('drive-videos')
      for await (const handle of dir.values()) {
        if (handle.kind !== 'file') continue
        if (damage === 'evict') return dir.removeEntry(handle.name)
        const size = (await handle.getFile()).size
        const stream = await handle.createWritable()
        await stream.write(new Uint8Array(damage === 'partial' ? 1 : size))
        return stream.close()
      }
      throw new Error('Missing cached video')
    }, damage)
    const expected = downloads + 1
    await second.click()
    await play(expected)
  }
  const original = drive.contents.get(video.id)!
  await drive.upload({ id: video.id, data: new Blob([original, ' '], { type: original.type }) }, signal)
  await second.click()
  await play(5)
  await page.getByLabel('Drive account').click()
  await page.getByText('Clear video cache').click()
  await expect(page.getByText('Video cache cleared')).toBeVisible()
  await second.click()
  await play(6)
})

test('quota failure leaves annotations and permits an uncached retry', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'movie' }
  await connect(page, plan)
  await page.evaluate(() => {
    Object.defineProperty(FileSystemFileHandle.prototype, 'createWritable', {
      value: async () => new WritableStream({
        write() { throw new DOMException('Full', 'QuotaExceededError') },
      }),
    })
  })
  await page.locator('.drive .card-link').click()
  await expect(page.getByText(/Browser storage full/)).toBeVisible()
  await expect(page.getByText('Left', { exact: true })).toBeVisible()
  await expect(page.getByText('Open video in Drive')).toHaveAttribute('href', /movie/)
  await page.getByText('Retry without caching', { exact: true }).click()
  await expect(page.locator('video')).toBeVisible()
})

test('interrupted media never becomes a cache hit and a playback error can be retried', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'movie' }
  await connect(page, plan)
  let downloads = 0
  await page.route('**/files/movie?alt=media', route => ++downloads === 1 ? route.abort() : route.fallback())
  await page.locator('.drive .card-link').click()
  await expect(page.getByText('Left', { exact: true })).toBeVisible()
  await page.getByText('Retry video', { exact: true }).click()
  const player = page.locator('video')
  await expect.poll(() => player.evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThan(0)
  expect(downloads).toBe(2)
  await player.dispatchEvent('error')
  await expect(player).toHaveCount(0)
  await page.getByText('Retry video', { exact: true }).click()
  await expect(player).toBeVisible()
  expect(downloads).toBe(2)
  await page.getByText('All Breakdowns').click()
  await page.getByLabel('Drive account').click()
  await page.getByText('Disconnect', { exact: true }).click()
  await expect.poll(() => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('drive-videos')
    return (await dir.keys().next()).done
  })).toBe(true)
})

test('returning to a visible tab rechecks video access and releases revoked playback', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'movie' }
  const { video } = await connect(page, plan)
  await page.locator('.drive .card-link').click()
  const player = page.locator('video')
  await expect(player).toBeVisible()
  const url = await player.getAttribute('src')
  video.capabilities!.canDownload = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText(/Video download denied/)).toBeVisible()
  await expect(player).toHaveCount(0)
  await expect(page.getByText('Left', { exact: true })).toBeVisible()
  expect(await page.evaluate(url => fetch(url!).then(() => true, () => false), url)).toBe(false)
})

test('foreground checks preserve checksumless playback until the recording changes', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'movie' }
  const { video, drive } = await connect(page, plan)
  video.sha256Checksum = undefined
  let transfers = 0
  page.on('request', request => {
    if (request.url().includes('/files/movie?alt=media')) transfers++
  })
  async function resume() {
    const metadata = page.waitForResponse(response => response.url().includes('/files/movie?fields='))
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await (await metadata).finished()
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  await page.locator('.drive .card-link').click()
  const player = page.locator('video')
  await expect.poll(() => player.evaluate(v => (v as HTMLVideoElement).readyState)).toBeGreaterThan(0)
  await player.evaluate(v => { (v as HTMLVideoElement).currentTime = 1.5 })
  const src = await player.getAttribute('src')
  for (let i = 0; i < 3; i++) await resume()
  expect(transfers).toBe(1)
  await expect(player).toHaveAttribute('src', src!)
  await expect(player).toHaveJSProperty('currentTime', 1.5)

  const replacement = new Blob([drive.contents.get(video.id)!, ' '], { type: video.mimeType })
  drive.contents.set(video.id, replacement)
  video.size = String(replacement.size)
  video.headRevisionId = 'first'
  await resume()
  await expect.poll(() => transfers).toBe(2)
  await expect(player).toBeVisible()
  await expect(player).not.toHaveAttribute('src', src!)

  const second = await player.getAttribute('src')
  await resume()
  await expect(player).toHaveAttribute('src', second!)
  video.headRevisionId = 'second'
  await resume()
  await expect.poll(() => transfers).toBe(3)
  await expect(player).toBeVisible()
  await expect(player).not.toHaveAttribute('src', second!)
})

test('an oversized linked video leaves annotations and external playback available without fetching media', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'movie' }
  const { video } = await connect(page, plan)
  video.size = '250000001'
  let downloads = 0
  page.on('request', request => {
    if (request.url().includes('/files/movie?alt=media')) downloads++
  })
  await page.locator('.drive .card-link').click()
  await expect(page.getByText(/250 MB/)).toBeVisible()
  await expect(page.getByText('Open video in Drive')).toHaveAttribute('href', /movie/)
  await expect(page.getByText('Left', { exact: true })).toBeVisible()
  await expect(page.locator('video')).toHaveCount(0)
  await expect(page.getByText('Retry without caching')).toHaveCount(0)
  await expect(page.getByText('Retry video', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/Choose a smaller video/)).toHaveCount(0)
  await page.getByText('Edit Breakdown').click()
  await expect(page.getByLabel('Breakdown title')).toBeEditable()
  expect(downloads).toBe(0)
})

test('an oversized local replacement leaves the original video playing', async ({ page }) => {
  const plan = sample()
  await seedStorage(page, { plans: [{ ...plan, video: { kind: 'local', fileName: 'practice.webm' } }] })
  await page.goto('')
  await page.locator('.card-link').click()
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByLabel('Re-open video').setInputFiles('e2e/practice.webm')
  const player = page.locator('video')
  const src = await player.getAttribute('src')
  await openMenu(page, 'Video: local file')
  await page.getByLabel('Open a video from this device').evaluate(input => {
    const file = new File(['clip'], 'large.mp4', { type: 'video/mp4' })
    Object.defineProperty(file, 'size', { value: 250_000_001 })
    Object.defineProperty(input, 'files', { value: [file] })
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(page.getByText(/250 MB/)).toBeVisible()
  await expect(player).toHaveAttribute('src', src!)
})

test('adding an oversized Drive video leaves the editor ready to choose again', async ({ page }) => {
  const { video, doc, drive } = await connect(page)
  const size = video.size
  video.size = '250000001'
  const original = drive.contents.get(doc.id)
  await page.locator('.drive .card-link').click()
  await page.getByText('Edit Breakdown').click()
  await page.getByText('Add video').click()
  await page.getByText('Practice', { exact: true }).click()
  const dialog = page.getByRole('dialog')
  const choice = dialog.getByRole('button', { name: /Dance.webm/ })
  await expect(choice).toBeDisabled()
  await expect(choice).toContainText('Over 250 MB')
  video.size = size
  await dialog.getByRole('button', { name: 'Refresh' }).click()
  await expect(choice).toBeEnabled()
  await expect(choice).not.toContainText('Over 250 MB')
  // A replacement in Drive can invalidate the listing before confirmation.
  video.size = '250000001'
  await choice.click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save video' }).click()
  await expect(page.getByText(/250 MB/)).toBeVisible()
  await expect(page.getByText('Updating Breakdown…')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Reconnect' })).toHaveCount(0)
  await expect(page.getByText('Add video')).toBeEnabled()
  expect(drive.contents.get(doc.id)).toBe(original)
})

test('a reader can open an oversized video in Drive without editor or retry prompts', async ({ page }) => {
  const plan = sample()
  plan.video = { kind: 'drive', id: 'movie' }
  const { doc, video } = await connect(page, plan)
  doc.capabilities!.canEdit = false
  video.size = '250000001'
  await page.locator('.drive .card-link').click()
  await expect(page.getByText('View only')).toBeVisible()
  await expect(page.getByText(/250 MB limit.*Open it in Drive/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open video in Drive' })).toHaveAttribute('href', /movie/)
  await expect(page.getByRole('button', { name: /Retry video|Retry without caching|Authorize video/ })).toHaveCount(0)
  await expect(page.getByText('Left', { exact: true })).toBeVisible()
})
