import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold, installFakePicker, installFakeSignIn, pickerWindows } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

const grant = { token: 'teacher', expiresIn: 3600 }
async function example(savedKey?: string) {
  const teacher = account('teacher', 'teacher@example.test')
  const { drive } = teacher
  const signal = new AbortController().signal
  const video = await drive.upload({ id: 'clip', create: { parent: 'outside', name: 'Class.mp4' },
    data: new Blob(['test'], { type: 'video/mp4' }) }, signal)
  const plan = makeBreakdown({ title: 'Feedback', patterns: [makePattern({ title: 'Turn', notes: 'Step' })],
    video: { kind: 'drive', id: video.id, resourceKey: savedKey } })
  const doc = await drive.upload({ id: 'feedback', create: { parent: 'outside', name: 'Feedback.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) }, signal)
  return { teacher, drive, video, doc }
}

test('share a keyed link, recover partial failure, then revoke only the Breakdown', async ({ page }) => {
  const { teacher, drive, video, doc } = await example()
  drive.deniedShares.add(video.id)
  await fakeDriveApi(page, { teacher })
  await page.goto('/#/drive/feedback?resourcekey=test-key')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('App link')).toHaveValue(/\/#\/drive\/feedback\?resourcekey=test-key&video=clip$/)
  await dialog.getByLabel('Email').fill('recipient@example.test')
  await dialog.getByLabel('Role').selectOption('writer')
  await expect(dialog.getByText('Grants Viewer access to the video.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog.getByText(/Video: Access unconfirmed/)).toBeVisible()
  drive.deniedShares.clear()
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog.getByText(/Video: Viewer granted/)).toBeVisible()
  const editor = dialog.getByRole('button', { name: 'Editor access for recipient@example.test on Feedback.breakdown' })
  const viewer = dialog.getByRole('button', { name: 'Viewer access for recipient@example.test on Class.mp4' })
  await viewer.click()
  await expect(dialog.getByText('Make Editor')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: 'Remove access' })).toBeVisible()
  await editor.click()
  await expect(viewer).toHaveAttribute('aria-expanded', 'false')
  await expect(dialog.getByText('Make Viewer')).toBeVisible()
  await dialog.getByRole('button', { name: 'Remove access' }).click()
  await expect(dialog.getByText(/Grant removed/)).toBeVisible()
  expect(await drive.permissions(doc)).toEqual([])
  expect(await drive.permissions(video)).toMatchObject([{ role: 'reader' }])
})

test('opting out of video sharing leaves existing video access alone', async ({ page }) => {
  const { teacher, drive, doc, video } = await example()
  const viewer = { id: 'viewer', type: 'user', role: 'reader', emailAddress: 'viewer@example.test' }
  drive.grants.set(video.id, [viewer])
  await fakeDriveApi(page, { teacher })
  await page.goto('/#/drive/feedback')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const include = dialog.getByRole('checkbox', { name: /Include video/ })
  await expect(include).toBeChecked()
  await include.uncheck()
  await expect(dialog.getByText('Video access stays unchanged.')).toBeVisible()
  await dialog.getByLabel('Email').fill('recipient@example.test')
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog.getByText('recipient@example.test')).toBeVisible()
  expect(await drive.permissions(doc)).toMatchObject([{ emailAddress: 'recipient@example.test' }])
  expect(await drive.permissions(video)).toEqual([viewer])
})

/** A Breakdown and Video someone else owns, as the recipient's Drive holds them once approved. */
async function received(savedKey?: string) {
  const { teacher: reader, drive, doc, video } = await example(savedKey)
  // A playable recording, so the player keeps it.
  const recording = new Blob([new Uint8Array(await readFile('e2e/practice.webm'))], { type: 'video/webm' })
  await drive.upload({ id: video.id, data: recording }, new AbortController().signal)
  video.mimeType = recording.type
  for (const file of [doc, video]) Object.assign(file, { ownedByMe: false, parents: undefined, capabilities: { canDownload: true } })
  const approve = (...files: Array<typeof doc>) => drive.files.push(...files)
  const revoke = (file: typeof doc) => { drive.files = drive.files.filter(item => item.id !== file.id) }
  return { reader, drive, doc, video, approve, revoke }
}
const sharedSection = (page: Page) => page.locator('.shared')
const sharedTile = (page: Page, name = 'Feedback') => sharedSection(page).getByRole('heading', { name })
async function connect(page: Page) {
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
}

test('a shared Breakdown follows Drive across reload, Disconnect, a second browser, a rename and lost access', async ({ page, browser, baseURL }) => {
  const { reader, drive, doc, revoke } = await received()
  await fakeDriveApi(page, { teacher: reader })
  await page.goto('')
  await connect(page)
  await expect(sharedTile(page)).toBeVisible()
  await expect(page.getByText('Forget')).toHaveCount(0)

  // The tile is on screen before Drive answers.
  const release = hold(reader)
  await page.reload()
  await expect(sharedTile(page)).toBeVisible()
  release()

  await page.getByLabel('Drive account').click()
  await page.getByRole('button', { name: 'Disconnect' }).click()
  await expect(sharedSection(page)).toHaveCount(0)
  await connect(page)
  await expect(sharedTile(page)).toBeVisible()

  const second = await browser.newContext({ baseURL })
  const other = await second.newPage()
  await installFakeSignIn(other)
  await fakeDriveApi(other, { teacher: reader })
  await other.goto('')
  await connect(other)
  await expect(sharedTile(other)).toBeVisible()
  await second.close()

  // The owner files it elsewhere under another name.
  Object.assign(doc, { name: 'Week 2.breakdown', parents: ['another-folder'] })
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(sharedSection(page).getByText('Week 2.breakdown')).toBeVisible()

  revoke(doc)
  // Another tab confirmed it after this tab's check began: the entry outlives this tab's 404.
  await rememberedViews(page, { 'teacher/shared/feedback': { id: 'feedback', storedAt: Date.now() + 600_000 } })
  await page.reload()
  await expect(page.getByText('Open another Breakdown')).toBeVisible()
  await expect(sharedSection(page)).toHaveCount(0)
  await page.waitForLoadState('networkidle')
  expect(await rememberedViews(page)).toContain('teacher/shared/feedback')
  await rememberedViews(page, { 'teacher/shared/feedback': { id: 'feedback' } })
  await page.reload()
  await expect.poll(() => rememberedViews(page)).not.toContain('teacher/shared/feedback')
  expect(drive.files.some(file => file.id === doc.id)).toBe(false)
})

test('one Google window approves the Breakdown and its Video, and the tile shows before Drive lists it', async ({ page }) => {
  const { reader, drive, doc, video, approve, revoke } = await received()
  revoke(doc)
  revoke(video)
  await fakeDriveApi(page, { teacher: reader })
  await page.goto('/#/drive/feedback?video=clip')
  await installFakePicker(page, [['feedback', 'clip']])
  await connect(page)
  const authorize = page.getByRole('button', { name: 'Authorize Breakdown and video' })
  await expect(authorize).toBeVisible()
  drive.unlisted.add(doc.id)
  approve(doc, video)
  await authorize.click()
  await expect(page.getByRole('heading', { name: 'Feedback' })).toBeVisible()
  await expect(page.locator('video')).toHaveCount(1)
  await expect(page.getByText('Authorize video')).toHaveCount(0)
  expect(await pickerWindows(page)).toEqual([{ ids: ['feedback', 'clip'], multiple: true }])
  await page.getByText('All Breakdowns').click()
  await expect(sharedTile(page)).toBeVisible()
  // Drive's list still leaves it out after a reload.
  const listed = page.waitForResponse(response => response.url().includes('not+%27me%27+in+owners'))
  await page.reload()
  await listed
  await page.waitForLoadState('networkidle')
  await expect(sharedTile(page)).toBeVisible()
})

test('approving only one of the two files works, whichever comes first', async ({ page }) => {
  const { reader, doc, video, approve, revoke } = await received()
  revoke(doc)
  revoke(video)
  await fakeDriveApi(page, { teacher: reader })
  await page.goto('/#/drive/feedback?video=clip')
  await installFakePicker(page, [['clip'], ['feedback'], ['clip']])
  await connect(page)
  const authorize = page.getByRole('button', { name: 'Authorize Breakdown and video' })
  await authorize.click()
  await expect(page.getByText('The video is authorized. Now authorize the Breakdown to open it.')).toBeVisible()
  approve(doc)
  await authorize.click()
  // Notes stay readable without the Video, and its separate step is still there.
  await expect(page.getByRole('heading', { name: 'Feedback' })).toBeVisible()
  await expect(page.getByText('Turn')).toBeVisible()
  approve(video)
  await page.getByRole('button', { name: 'Authorize video' }).click()
  await expect(page.locator('video')).toHaveCount(1)
  expect((await pickerWindows(page)).map(item => item.ids)).toEqual([['feedback', 'clip'], ['feedback', 'clip'], ['clip']])
})

test('links without a Video ask for the Breakdown alone, and a replaced Video falls back to its own step', async ({ page }) => {
  const { reader, doc, video, approve, revoke } = await received()
  revoke(doc)
  revoke(video)
  await fakeDriveApi(page, { teacher: reader })
  await page.goto('/#/drive/feedback')
  await installFakePicker(page, ['cancel', ['feedback', 'old-clip'], ['clip']])
  await connect(page)
  await page.getByRole('button', { name: 'Authorize Breakdown', exact: true }).click()
  await expect.poll(() => pickerWindows(page)).toEqual([{ ids: ['feedback'], multiple: false }])

  await page.evaluate(() => { location.hash = '/drive/feedback?video=old-clip&videokey=old-key' })
  approve(doc)
  await page.getByRole('button', { name: 'Authorize Breakdown and video' }).click()
  await expect(page.getByText('Turn')).toBeVisible()
  approve(video)
  await page.getByRole('button', { name: 'Authorize video' }).click()
  await expect(page.locator('video')).toHaveCount(1)
  expect((await pickerWindows(page)).at(-1)).toEqual({ ids: ['clip'], multiple: false })
})

test('a failed shared list keeps the tiles and says so', async ({ page }) => {
  const { reader, drive } = await received()
  await fakeDriveApi(page, { teacher: reader })
  await page.goto('')
  await connect(page)
  await expect(sharedTile(page)).toBeVisible()
  drive.sharedListIncomplete = true
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(sharedSection(page).getByRole('status')).toHaveText('Could not check which Breakdowns are shared with you. Refresh to try again.')
  await expect(sharedTile(page)).toBeVisible()
  drive.sharedListIncomplete = false
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(sharedSection(page).getByRole('status')).toHaveCount(0)
  await expect(sharedTile(page)).toBeVisible()
})

/** What this browser remembers of Drive, by key. `change` replaces entries first. */
function rememberedViews(page: Page, change: Record<string, unknown> = {}) {
  return page.evaluate(change => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open('dance-breakdown-drive')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const transaction = request.result.transaction('views', 'readwrite')
      const views = transaction.objectStore('views')
      for (const [key, value] of Object.entries(change)) views.put(value, key)
      const keys = views.getAllKeys()
      transaction.oncomplete = () => { request.result.close(); resolve(keys.result.map(String)) }
    }
  }), change)
}

for (const cause of ['an interrupted refresh', 'the storage used before #17']) {
  test('notes of a shared Breakdown stay hidden until Drive confirms access, after ' + cause, async ({ page }) => {
    const { reader, doc, revoke } = await received()
    await fakeDriveApi(page, { teacher: reader })
    let answer!: () => void
    const answered = new Promise<void>(resolve => { answer = resolve })
    if (cause === 'an interrupted refresh') {
      await page.route(/files\/feedback\?alt=media/, async route => { await answered; await route.fallback() })
    }
    await page.goto('')
    const download = page.waitForRequest(/files\/feedback\?alt=media/)
    await connect(page)
    await download
    if (cause === 'an interrupted refresh') {
      const videos = page.getByRole('button', { name: 'Videos', exact: true })
      await videos.click()
      await expect(videos).toHaveAttribute('aria-pressed', 'true')
      answer()
      await expect.poll(() => rememberedViews(page)).toContain('teacher/document/feedback')
      expect(await rememberedViews(page)).not.toContain('teacher/shared/feedback')
    } else {
      await expect(sharedTile(page)).toBeVisible()
      await expect.poll(() => rememberedViews(page)).toContain('teacher/shared/feedback')
      await rememberedViews(page, { 'teacher/shared/feedback': { id: 'feedback' } })
    }

    revoke(doc)
    const release = hold(reader)
    await page.evaluate(() => { history.replaceState(null, '', '#/drive/feedback?video=clip') })
    await page.reload()
    await expect(page.getByText('Opening Breakdown…')).toBeVisible()
    await expect(page.getByText('Turn')).toHaveCount(0)
    await expect(page.getByText('Step')).toHaveCount(0)
    release()
    await expect(page.getByRole('button', { name: 'Authorize Breakdown and video' })).toBeVisible()
  })
}

for (const source of ['link', 'Picker']) {
  test('the Video key from the ' + source + ' serves every later check, Share and Save a copy', async ({ page }) => {
    // Google's own answer also replaces an outdated key saved in the Breakdown.
    const { reader, doc, video } = await received(source === 'Picker' ? 'outdated' : undefined)
    doc.capabilities!.canCopy = true
    reader.requiredKeys = { [video.id]: 'needed' }
    await fakeDriveApi(page, { teacher: reader })
    await page.goto('/#/drive/feedback' + (source === 'link' ? '?video=clip&videokey=needed' : ''))
    await installFakePicker(page, [['clip']], { clip: 'needed' })
    await connect(page)
    if (source === 'Picker') await page.getByRole('button', { name: 'Authorize video' }).click()
    await expect(page.locator('video')).toHaveCount(1)

    const checked = page.waitForResponse(/files\/clip\?fields/)
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    expect((await checked).status()).toBe(200)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('video')).toHaveCount(1)
    await expect(page.getByText('Authorize video')).toHaveCount(0)

    await page.getByRole('button', { name: 'Share', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('button', { name: 'Refresh' })).toBeEnabled()
    await expect(dialog.getByLabel('App link')).toHaveValue(/\?video=clip&videokey=needed$/)
    await expect(dialog.getByText('Class.mp4')).toBeVisible()
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByRole('button', { name: 'Save a copy' }).click()
    await expect(dialog.getByLabel(/Use the original video/)).toBeEnabled()
  })
}

test('a Video key from Picker stays with the account that chose it', async ({ page }) => {
  const { reader, drive, doc, video } = await received()
  // The first account can open only the Video.
  drive.files = drive.files.filter(file => file !== doc)
  const other = account('other', 'other@example.test')
  other.drive.files.push(doc, video)
  other.drive.contents = drive.contents
  await fakeDriveApi(page, { teacher: reader, other })
  const keys: Array<string | undefined> = []
  page.on('request', request => {
    if (request.headers().authorization === 'Bearer other' && request.url().includes('/files/clip')) {
      keys.push(request.headers()['x-goog-drive-resource-keys'])
    }
  })
  await page.goto('/#/drive/feedback?video=clip')
  await installFakePicker(page, [['clip']], { clip: 'only-teacher' })
  await connect(page)
  await page.getByRole('button', { name: 'Authorize Breakdown and video' }).click()
  await expect(page.getByText('The video is authorized.')).toBeVisible()
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click()
  await answerSignIn(page, { token: 'other', expiresIn: 3600 })
  await expect(page.locator('video')).toHaveCount(1)
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText('Class.mp4')).toBeVisible()
  await expect(dialog.getByLabel('App link')).toHaveValue(/\?video=clip$/)
  expect(keys.length).toBeGreaterThan(0)
  expect(keys.filter(Boolean)).toEqual([])
})

test('a key newly saved in the Breakdown replaces the link’s in Share and Save a copy', async ({ page }) => {
  const { reader, drive, doc } = await received()
  doc.capabilities = { canDownload: true, canCopy: true, canEdit: true }
  await fakeDriveApi(page, { teacher: reader })
  await page.goto('/#/drive/feedback?video=clip&videokey=old')
  await connect(page)
  await expect(page.locator('video')).toHaveCount(1)
  const dialog = page.getByRole('dialog')
  async function saveKey(key: string) {
    const plan = makeBreakdown({ title: 'Feedback', video: { kind: 'drive', id: 'clip', resourceKey: key } })
    await drive.upload({ id: doc.id, data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) },
      new AbortController().signal)
    reader.requiredKeys = { clip: key }
  }
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog.getByText('Class.mp4')).toBeVisible()
  await saveKey('correct')
  await dialog.getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog.getByLabel('App link')).toHaveValue(/\?video=clip&videokey=correct$/)
  await expect(dialog.getByText('Class.mp4')).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()

  await expect(page.locator('video')).toHaveCount(1)
  await page.getByRole('button', { name: 'Save a copy' }).click()
  await expect(dialog.getByLabel(/Use the original video/)).toBeEnabled()
  // The dialog reads both files again right before it writes.
  await saveKey('newest')
  await dialog.getByRole('button', { name: /^Save/ }).click()
  await expect(dialog.getByText(/changed in Drive/)).toBeVisible()
  await expect(dialog.getByLabel(/Use the original video/)).toBeEnabled()
})

test('an unavailable video requires explicit document-only sharing and a replacement waits for consent', async ({ page }) => {
  const { teacher, drive, doc, video } = await example()
  video.capabilities!.canShare = false
  video.ownedByMe = false
  doc.shared = true
  await fakeDriveApi(page, { teacher })
  await page.goto('/#/drive/feedback')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByText(/Video sharing unavailable/)).toBeVisible()
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await dialog.getByLabel('Email').fill('reader@example.test')
  await dialog.getByText('Share without video').click()
  await expect(dialog.getByText('Share without video')).toBeEnabled()
  await expect(dialog.getByText(/reader@example.test/)).toBeVisible()
  expect(await drive.permissions(video)).toEqual([])
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByText('Edit Breakdown').click()
  await page.getByText('Change video').click()
  await page.getByLabel('Upload video').setInputFiles({
    name: 'practice.webm', mimeType: 'video/webm', buffer: await readFile('e2e/practice.webm'),
  })
  await dialog.getByRole('button', { name: 'Save video' }).click()
  await expect(dialog.getByText('Share the new video?')).toBeVisible()
  const offer = dialog.getByText('Share video as Viewer')
  await expect(offer).toBeVisible()
  const replacement = drive.files.find(file => file.name === 'practice.webm')!
  expect(await drive.permissions(replacement)).toEqual([])
  await offer.click()
  await expect(dialog.getByText(/Video: Viewer granted/)).toBeVisible()
  expect(await drive.permissions(replacement)).toMatchObject([{ role: 'reader', emailAddress: 'reader@example.test' }])
})

test('a late shared file can be authorized after cancellation and a wrong general selection', async ({ page }) => {
  const { teacher, drive, doc } = await example()
  drive.files.splice(drive.files.indexOf(doc), 1)
  await fakeDriveApi(page, { teacher })
  await page.goto('/#/drive/feedback?resourcekey=sample')
  await installFakePicker(page, ['cancel', ['wrong'], ['feedback']])
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
  const authorize = page.getByText('Authorize Breakdown')
  await expect(page.getByText('Open Breakdown in Drive')).toHaveAttribute('href', /id=feedback&resourcekey=sample/)
  await authorize.click()
  await page.getByText('Browse Drive', { exact: true }).click()
  await expect(page.getByText(/Choose the linked file/)).toBeVisible()
  drive.files.push(doc)
  await authorize.click()
  await expect(page.getByRole('heading', { name: 'Feedback' })).toBeVisible()
  await expect(page.getByText(/Choose the linked file/)).toHaveCount(0)
})

test('remembered shared entries never follow a switch or late response to another account', async ({ page }) => {
  const { teacher, doc } = await example()
  doc.ownedByMe = false
  doc.capabilities = { canDownload: true }
  const other = account('other', 'other@example.test')
  const unexpected: string[] = []
  page.on('request', request => {
    if (request.headers().authorization === 'Bearer other' && request.url().includes('/files/feedback')) {
      unexpected.push(request.url())
    }
  })
  await fakeDriveApi(page, { teacher, other })
  await page.goto('/#/drive/feedback')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
  await expect(page.getByText('View only')).toBeVisible()
  await page.getByText('All Breakdowns').click()
  const card = page.getByRole('heading', { name: 'Feedback' })
  await expect(card).toBeVisible()

  // Drive's lists answer. The check of the shared file itself arrives late.
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const get = teacher.drive.get.bind(teacher.drive)
  teacher.drive.get = async id => { if (id === doc.id) await held; return get(id) }
  const pending = page.waitForRequest(request => request.url().includes('/files/feedback'))
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await pending
  async function switchAccount(token: string) {
    await page.getByLabel('Drive account').click()
    await page.getByRole('button', { name: 'Switch account' }).click()
    await answerSignIn(page, { token, expiresIn: 3600 })
    await expect(page.getByLabel('Drive account')).toContainText(token + '@example.test')
  }
  try { await switchAccount('other') } finally { release() }
  await expect(card).toHaveCount(0)
  await expect(page.getByText('Shared with you')).toHaveCount(0)
  const discovery = page.waitForResponse(response => response.url().includes('/drive/v3/files?q='))
  await page.reload()
  await discovery
  await expect(page.getByLabel('Drive account')).toContainText(other.email)
  await expect(page.getByText('Shared with you')).toHaveCount(0)
  await expect(card).toHaveCount(0)
  await switchAccount('teacher')
  await expect(card).toBeVisible()
  expect(unexpected).toEqual([])
})

test('refreshing Share follows a changed recording and keeps owner controls available', async ({ page }) => {
  const { teacher, drive, doc, video } = await example()
  const signal = new AbortController().signal
  const editor = { id: 'editor', type: 'user', role: 'writer', emailAddress: 'editor@example.test' }
  drive.grants.set(doc.id, [editor])
  drive.grants.set(video.id, [{ ...editor, role: 'reader' }])
  await fakeDriveApi(page, { teacher })
  await page.goto('/#/drive/feedback')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const editorAccess = dialog.getByRole('button', { name: 'Editor access for editor@example.test on Feedback.breakdown' })
  await editorAccess.click()
  await expect(dialog.getByText('Remove access')).toBeVisible()
  const replacement = await drive.upload({ id: 'replacement', create: { parent: 'outside', name: 'New.mp4' },
    data: new Blob(['new'], { type: 'video/mp4' }) }, signal)
  const plan = makeBreakdown({ title: 'Changed', video: { kind: 'drive', id: replacement.id } })
  await drive.upload({ id: doc.id, data: new Blob([JSON.stringify(exportBreakdown(plan))]) }, signal)
  await dialog.getByText('Refresh').click()
  await expect(dialog.getByRole('link', { name: 'New.mp4' })).toBeVisible()
  await expect(dialog.getByRole('checkbox', { name: /Include video/ })).not.toBeChecked()
  await expect(dialog.getByText('Class.mp4')).toHaveCount(0)
  await expect(dialog.getByText('Remove access')).toHaveCount(0)
  await editorAccess.click()
  await dialog.getByText('Remove access').click()
  await expect(dialog.getByText(/Grant removed/)).toBeVisible()
  expect(await drive.permissions(doc)).toEqual([])
  expect(await drive.permissions(video)).toMatchObject([{ role: 'reader' }])
  expect(await drive.permissions(replacement)).toEqual([])
})

test('long names fit the sharing dialog with access controls open', async ({ page }) => {
  const { teacher, drive, doc, video } = await example()
  const name = 'footwork'.repeat(7)
  doc.name = name + '.breakdown'
  video.name = name + '.mp4'
  drive.grants.set(doc.id, [{ id: 'reader', emailAddress: name + '@example.test', role: 'reader', type: 'user' }])
  await fakeDriveApi(page, { teacher })
  await page.goto('/#/drive/feedback')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, grant)
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /Viewer access for/ }).click()
  await expect(dialog.getByText('Make Editor')).toBeVisible()
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})
