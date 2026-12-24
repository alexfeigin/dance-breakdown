import { readFile } from 'node:fs/promises'
import type { Page, Route } from '@playwright/test'
import { downloadFrom, expect, openMenu, readDownload, seedStorage, test, viewFrom } from './fixtures'
import { account, answerSignIn, fakeDriveApi, installFakeSignIn } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'
import { DriveError } from '../src/lib/drive'
import { readDocument } from '../src/lib/driveDocuments'
import type { Breakdown, VideoRef } from '../src/lib/types'

const { signal } = new AbortController()
const lesson = (title: string, video: VideoRef | null = null) => makeBreakdown({
  title, video, patterns: [makePattern({ title: title + ' turn', notes: 'Step', leaders: 'Left', followers: 'Right', timestamp: 1 })],
})
const file = (plan: Breakdown) => new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' })
const roles = {
  Owner: { ownedByMe: true, capabilities: { canCopy: true, canDownload: true, canEdit: true, canShare: true, canTrash: true } },
  Editor: { ownedByMe: false, shared: true, capabilities: { canCopy: true, canDownload: true, canEdit: true, canShare: true } },
  Viewer: { ownedByMe: false, shared: true, capabilities: { canCopy: true, canDownload: true } },
}

/** One account that owns a Breakdown, edits a second one and may only view a third. All use its recording. */
async function connect(page: Page, local: Breakdown[] = [], video = true) {
  const me = account('me', 'me@example.test')
  const { drive } = me
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  await drive.upload({ id: 'clip', create: { parent: videos.id, name: 'Clip.webm' },
    data: new Blob([new Uint8Array(await readFile('e2e/practice.webm'))], { type: 'video/webm' }) }, signal)
  for (const [role, rights] of Object.entries(roles)) {
    const doc = await drive.upload({ id: role, create: { parent: role === 'Owner' ? docs.id : 'theirs', name: role + '.breakdown' },
      data: file(lesson(role, video ? { kind: 'drive', id: 'clip' } : null)) }, signal)
    Object.assign(doc, structuredClone(rights))
  }
  await fakeDriveApi(page, { me })
  if (local.length) await seedStorage(page, { plans: local, library: [] })
  await page.goto('')
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.locator('.drive .card-link h2')).toHaveText(['Owner', 'Editor', 'Viewer'])
  const doc = (id: string) => drive.files.find(item => item.id === id)!
  return { me, drive, docs, doc, plan: async (id: string) => readDocument(await drive.contents.get(id)!.text()),
    inBreakdowns: () => drive.files.filter(item => item.parents?.includes(docs.id) && item.name.endsWith('.breakdown') && !item.trashed) }
}

const tile = (page: Page, title: string) => page.locator('.breakdown-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
const labels = (page: Page, title: string) => tile(page, title).locator('.menu-panel button')
async function choose(page: Page, title: string, action: string) {
  await tile(page, title).locator('summary').click()
  await tile(page, title).getByRole('button', { name: action }).click()
}
const uploads = 'https://www.googleapis.com/upload/drive/v3/**'
const refuse = (route: Route) => route.abort()
const home = (page: Page) => page.getByRole('link', { name: 'Breakdowns', exact: true }).click()

test('local and Drive tiles list the same actions, on screen and by keyboard', async ({ page }) => {
  await connect(page, [lesson('Local')])
  const shown: Record<string, string[]> = {}
  for (const title of ['Local', 'Owner', 'Editor', 'Viewer']) {
    const summary = tile(page, title).locator('summary')
    await summary.focus()
    await page.keyboard.press('Enter')
    await expect(labels(page, title).first()).toBeVisible()
    shown[title] = await labels(page, title).allTextContents().then(all => all.map(text => text.trim()))
    const panel = (await tile(page, title).locator('.menu-panel').boundingBox())!
    expect(panel.x).toBeGreaterThanOrEqual(0)
    expect(panel.x + panel.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    await page.keyboard.press('Escape')
    await expect(summary).toBeFocused()
  }
  const common = ['Open', 'View mode', 'Printable handout', 'Duplicate', 'Export (.json)', 'Delete']
  const extras = { Local: ['Save to Google Drive', 'Move to folder'], Owner: ['Share', 'Move to folder'] }
  for (const [title, own] of Object.entries(extras)) {
    expect(shown[title].filter(label => !own.includes(label))).toEqual(common)
    expect(shown[title].filter(label => own.includes(label))).toEqual(own)
  }
  // Editors who can't trash the file and Viewers see no action they have no right to.
  expect(shown.Editor).toEqual(['Open', 'View mode', 'Printable handout', 'Duplicate', 'Export (.json)', 'Share'])
  expect(shown.Viewer).toEqual(['View mode', 'Printable handout', 'Duplicate', 'Export (.json)', 'Share'])

  await tile(page, 'Local').locator('summary').focus()
  await page.keyboard.press('Enter')
  await expect(labels(page, 'Local').first()).toBeVisible()
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(tile(page, 'Local (copy)')).toBeVisible()
  await expect(tile(page, 'Local').locator('summary')).toBeFocused()
})

test('menus open and act by touch', async ({ page, hasTouch }) => {
  test.skip(!hasTouch, 'phone width only')
  await connect(page)
  await tile(page, 'Viewer').locator('summary').tap()
  await tile(page, 'Viewer').getByRole('button', { name: 'View mode' }).tap()
  await expect(page.getByRole('heading', { name: 'Viewer', exact: true })).toBeVisible()
})

for (const role of ['Owner', 'Editor', 'Viewer'] as const) {
  test('each Drive tile action works for the ' + role, async ({ page }) => {
    const { drive, doc, inBreakdowns, plan } = await connect(page)
    const dialog = page.getByRole('dialog')
    const before = await plan(role)

    await tile(page, role).locator('.card-link').click()
    if (role === 'Viewer') {
      await expect(page.getByText('View only')).toBeVisible()
      await expect(page.getByRole('heading', { name: role, exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Edit Breakdown' })).toHaveCount(0)
    } else await expect(page.getByLabel('Breakdown title')).toHaveValue(role)
    // Only the click asked for the editor. A reload doesn't.
    await expect(page).not.toHaveURL(/edit/)
    await page.reload()
    await expect(page.locator('main.watch')).toBeVisible()
    await home(page)
    if (role !== 'Viewer') {
      await choose(page, role, 'Open')
      await expect(page.getByLabel('Breakdown title')).toHaveValue(role)
      // Only this click asked for the editor. A copied address doesn't.
      expect(page.url()).not.toContain('edit')
      await expect(page.locator('video')).toBeVisible()
      await home(page)
    }
    await choose(page, role, 'View mode')
    await expect(page.locator('main.watch')).toBeVisible()
    await home(page)
    await choose(page, role, 'Printable handout')
    await expect(page.locator('.sheet')).toContainText(role + ' turn')
    await home(page)

    const saved = JSON.parse(await readDownload(await downloadFrom(page, () => choose(page, role, 'Export')))).plans[0]
    expect(saved).toEqual(before)

    await choose(page, role, 'Share')
    await expect(dialog.getByRole('heading', { name: /Share/ })).toBeVisible()
    await expect(dialog.getByText('The recording changed in Drive', { exact: false })).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Close' }).click()

    await choose(page, role, 'Duplicate')
    await expect(dialog.getByLabel(/Use the original video/)).toBeChecked()
    await dialog.getByRole('button', { name: 'Save a copy to my Drive' }).click()
    await expect(dialog.getByText(/Copy saved to me@example.test/)).toBeVisible()
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(tile(page, role + ' (copy)')).toBeVisible()
    const copy = inBreakdowns().find(item => item.name === role + ' (copy).breakdown')!
    expect((await plan(copy.id)).video).toEqual({ kind: 'drive', id: 'clip' })
    expect(copy.shared).toBe(false)

    expect(await plan(role)).toEqual(before)
    if (role !== 'Owner') return
    await choose(page, role, 'Move to folder')
    await expect(page.getByText('Choose a folder for “Owner.breakdown”')).toBeVisible()
    await page.getByText('Cancel move').click()
    await choose(page, role, 'Delete')
    await expect(dialog).toContainText('Move “Owner.breakdown” to Drive trash?')
    await dialog.getByRole('button', { name: 'Delete Breakdown' }).click()
    await expect(tile(page, role)).toHaveCount(0)
    expect(doc(role).trashed).toBe(true)
    // The copy and the shared Breakdowns still use the recording, so it isn't offered.
    await expect(dialog).toHaveCount(0)
    expect(drive.files.find(item => item.id === 'clip')!.trashed).toBeFalsy()
  })
}

test('deleting the last Breakdown that uses a video offers the video separately', async ({ page }) => {
  const { drive, doc } = await connect(page)
  for (const id of ['Editor', 'Viewer']) {
    doc(id).capabilities!.canEdit = true
    await drive.upload({ id, data: file(lesson(id)) }, signal)
  }
  await choose(page, 'Owner', 'Delete')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(dialog).toContainText('Clip.webm')
  expect(doc('Owner').trashed).toBe(true)
  await dialog.getByRole('button', { name: 'Keep video' }).click()
  expect(doc('clip').trashed).toBeFalsy()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a tile never deletes a revision the user has not seen, or one with rights lost meanwhile', async ({ page }) => {
  const { drive, doc } = await connect(page, [], false)
  const dialog = page.getByRole('dialog')
  await choose(page, 'Owner', 'Delete')
  await expect(dialog).toBeVisible()
  await drive.upload({ id: 'Owner', data: file(lesson('Changed elsewhere')) }, signal)
  await dialog.getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(page.getByRole('alert')).toContainText('Could not confirm the current Breakdown')
  expect(doc('Owner').trashed).toBeFalsy()

  // The tile still shows the first revision, so the next attempt only updates it.
  await choose(page, 'Owner', 'Delete')
  await expect(page.getByRole('alert')).toContainText('changed in Drive since')
  doc('Owner').capabilities!.canTrash = false
  await page.locator('.drive .breakdown-card summary').first().click()
  await page.locator('.drive .breakdown-card').first().getByRole('button', { name: 'Delete' }).click()
  await dialog.getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(page.getByRole('alert')).toContainText('Cannot trash this Breakdown')
  expect(doc('Owner').trashed).toBeFalsy()
})

test('unsent edits in this browser stop tile actions that would drop them', async ({ page }) => {
  const { doc, inBreakdowns } = await connect(page, [], false)
  await choose(page, 'Owner', 'Open')
  await page.route(uploads, refuse)
  await page.getByLabel('Breakdown title').fill('Unsent')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible()
  await home(page)
  await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click()
  for (const action of ['Delete', 'Duplicate', 'Export', 'Share']) {
    await choose(page, 'Owner', action)
    await expect(page.getByRole('alert')).toContainText('has unsaved edits in this browser')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  expect(doc('Owner').trashed).toBeFalsy()
  expect(inBreakdowns()).toHaveLength(1)
  const drafts = await page.evaluate(() => Object.entries(localStorage)
    .filter(([key]) => key.startsWith('wcs-sequence-planner:drive:draft:["me","Owner"]')).map(([, text]) => text))
  expect(drafts).toEqual([expect.stringContaining('Unsent')])
  await choose(page, 'Owner', 'Printable handout')
  await expect(page.locator('.sheet h1')).toHaveText('Unsent')
})

test('the Drive handout shows unsaved edits, follows Drive, needs no video and returns after a reload', async ({ page }) => {
  const { drive, doc, plan } = await connect(page)
  await choose(page, 'Owner', 'Open')
  await expect(page.locator('video')).toBeVisible()
  await page.route(uploads, refuse)
  await page.getByLabel('Breakdown title').fill('On screen')
  await page.getByLabel('Breakdown title').blur()
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible()
  await openMenu(page, 'More')
  await page.getByRole('button', { name: 'Printable handout' }).click()
  // Same page: no question about leaving, and the edits stay.
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('.sheet h1')).toHaveText('On screen')
  await expect(page).toHaveURL(/#\/drive\/Owner\/print$/)
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('.drive-bar')).toBeHidden()
  await expect(page.locator('.sheet')).toBeVisible()
  await page.emulateMedia({ media: null })
  await page.unroute(uploads, refuse)
  await page.getByText('Back to Breakdown').click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('On screen')
  await page.getByRole('button', { name: 'Retry save' }).click()
  await expect(page.getByText('Synced', { exact: true })).toBeVisible()
  expect((await plan('Owner')).title).toBe('On screen')

  await page.goto('#/drive/Owner/print')
  const videoRequests: string[] = []
  page.on('request', request => { if (request.url().includes('/files/clip')) videoRequests.push(request.url()) })
  await page.reload()
  await expect(page.locator('.sheet h1')).toHaveText('On screen')
  const first = await downloadFrom(page, () => page.getByRole('button', { name: 'Download PNG' }).click())
  expect(first.suggestedFilename()).toBe('on-screen.png')
  await drive.upload({ id: 'Owner', data: file(lesson('Newer', { kind: 'drive', id: 'clip' })) }, signal)
  await expect(page.locator('.sheet h1')).toHaveText('Newer', { timeout: 7000 })
  const second = await downloadFrom(page, () => page.getByRole('button', { name: 'Download PNG' }).click())
  expect(second.suggestedFilename()).toBe('newer.png')
  expect(videoRequests).toEqual([])
  await page.getByText('Back to Breakdown').click()
  await expect(page.locator('video')).toBeVisible()

  await page.goto('#/drive/Owner/print')
  await expect(page.locator('.sheet')).toBeVisible()
  doc('Owner').capabilities!.canDownload = false
  await expect(page.getByText(/Download denied/)).toBeVisible({ timeout: 7000 })
  await expect(page.locator('.sheet')).toHaveCount(0)
})

test('Drive’s answer decides whether a tile opens the editor, not the listing', async ({ page }) => {
  const { doc } = await connect(page, [], false)
  await expect(tile(page, 'Viewer')).toContainText('1 pattern')
  doc('Editor').capabilities!.canEdit = false
  doc('Viewer').capabilities!.canEdit = true
  await tile(page, 'Editor').locator('.card-link').click()
  await expect(page.getByText('View only')).toBeVisible()
  await expect(page.locator('main.watch')).toBeVisible()
  await home(page)
  await tile(page, 'Viewer').locator('.card-link').click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Viewer')
})

test('local tiles and new Breakdowns open the editor', async ({ page }) => {
  await seedStorage(page, { plans: [{ ...lesson('Local'), description: 'About this lesson' }], library: [] })
  await page.goto('')
  await tile(page, 'Local').locator('.card-link').click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Local')
  await home(page)
  await choose(page, 'Local', 'View mode')
  await expect(page).toHaveURL(/\/view$/)
  await expect(page.getByText('About this lesson')).toBeVisible()
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Local')
  await home(page)
  await choose(page, 'Local', 'Open')
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Local')
  await home(page)
  await choose(page, 'Local', 'Printable handout')
  await expect(page.locator('.sheet')).toContainText('Local turn')
  await page.goto('')
  await page.getByRole('button', { name: 'Create on this browser' }).click()
  await expect(page.getByLabel('Breakdown title')).toBeFocused()
})

test('save a local tile to Drive, signing in first and keeping one whose video is missing', async ({ page }) => {
  const me = account('me', 'me@example.test')
  await fakeDriveApi(page, { me })
  await seedStorage(page, { plans: [lesson('Ready'), lesson('Needs video', { kind: 'local', fileName: 'clip.webm' })], library: [] })
  await page.goto('')
  await choose(page, 'Ready', 'Save to Google Drive')
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.getByText('Connected. Select Save to Google Drive to continue.')).toBeVisible()
  await page.locator('.save-row').getByRole('button', { name: 'Save to Google Drive' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Save to Drive' }).click()
  await expect(page.locator('.drive .card-link h2')).toHaveText(['Ready'])
  await expect(page.locator('.local .grid .card-link h2')).toHaveText(['Needs video'])
  await expect(page.locator('.save-row')).toBeHidden()

  await choose(page, 'Needs video', 'Save to Google Drive')
  await expect(page.locator('.save-row')).toContainText('re-open its video first')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.locator('.save-row').getByRole('link', { name: 'Needs video' }).click()
  await expect(page.getByText('Re-open video')).toBeVisible()
  expect(me.drive.files.filter(item => item.name.endsWith('.breakdown'))).toHaveLength(1)
})

test('one search covers this browser, the open Drive folder and shared Breakdowns, and names what it leaves out', async ({ page }) => {
  const { drive, docs } = await connect(page, [lesson('Local')])
  const course = drive.seedFolder(docs.id, 'Course', true)
  await drive.upload({ id: 'nested', create: { parent: course.id, name: 'Nested.breakdown' }, data: file(lesson('Nested')) }, signal)
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByText('Course', { exact: true })).toBeVisible()
  const search = page.getByLabel('Search Breakdowns')
  await search.fill('viewer TURN')
  await expect(page.locator('.card-link h2')).toHaveText(['Viewer'])
  await expect(page.getByText('No Breakdowns match “viewer TURN”.')).toBeVisible()
  await expect(page.getByText('Searching “Breakdowns” and Shared with you. Folders inside it aren’t searched.')).toBeVisible()
  await search.fill('nested')
  await expect(page.locator('.card-link')).toHaveCount(0)
  await page.getByText('Course', { exact: true }).click()
  await expect(page.locator('.card-link h2')).toHaveText(['Nested'])
  await search.fill('')
  await expect(page.locator('.card-link h2')).toHaveText(['Nested', 'Local'])
})

test('the Drive editor offers the local editor’s actions, including a YouTube link', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.route(/youtube(-nocookie)?\.com/, route => route.fulfill({ contentType: 'text/javascript', body: '' }))
  const { plan } = await connect(page, [lesson('Local')])
  const dialog = page.getByRole('dialog')
  async function more() {
    await expect(page.getByRole('button', { name: 'Copy Breakdown', exact: true })).toBeVisible()
    await openMenu(page, 'More')
    const all = await page.locator('.breakdown-header .menu-panel button').allTextContents()
    await openMenu(page, 'More')
    return all.map(text => text.trim())
  }
  await choose(page, 'Local', 'Open')
  const local = await more()
  await home(page)
  await choose(page, 'Owner', 'Open')
  await expect(page.locator('video')).toBeVisible()
  // The URL of a Drive Breakdown is its file ID, so only a local one can be edited.
  expect(await more()).toEqual(local.filter(label => label !== 'Edit URL…'))

  await openMenu(page, 'More')
  await page.getByRole('button', { name: 'Duplicate Breakdown' }).click()
  await expect(dialog.getByLabel(/Use the original video/)).toBeChecked()
  await dialog.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Change video' }).click()
  await dialog.getByLabel('YouTube link').fill('https://example.com/watch')
  await dialog.getByRole('button', { name: 'Use link' }).click()
  await expect(dialog.getByText('That doesn’t look like a YouTube link.')).toBeVisible()
  await dialog.getByLabel('YouTube link').fill('https://youtu.be/dQw4w9WgXcQ?t=42')
  await dialog.getByRole('button', { name: 'Use link' }).click()
  await dialog.getByRole('button', { name: 'Save video' }).click()
  await expect.poll(async () => (await plan('Owner')).video)
    .toEqual({ kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s', videoId: 'dQw4w9WgXcQ' })
  expect((await plan('Owner')).patterns[0]).toMatchObject({ title: 'Owner turn', timestamp: 1 })
})

test('a local video re-opens in View mode, and Space still plays it after a menu choice with the mouse', async ({ page }) => {
  await seedStorage(page, { plans: [lesson('Local', { kind: 'local', fileName: 'practice.webm' })], library: [] })
  await page.goto('')
  await viewFrom(tile(page, 'Local').locator('.card-link'))
  await expect(page).toHaveURL(/\/view$/)
  await page.getByLabel('Re-open video').setInputFiles('e2e/practice.webm')
  await expect(page.locator('video')).toBeVisible()
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await expect(page.locator('video')).toBeVisible()
  await page.locator('video').evaluate((video: HTMLVideoElement) => { video.muted = true })
  await openMenu(page, 'More')
  await page.getByRole('menuitemcheckbox', { name: /Auto-capitalize/ }).click()
  await page.keyboard.press('Space')
  await expect.poll(() => page.locator('video').evaluate((video: HTMLVideoElement) => !video.paused)).toBe(true)
  await expect(page.locator('.breakdown-header details[open]')).toHaveCount(0)
})

test('a tile showing an older revision is updated for review, not deleted', async ({ page }) => {
  const { drive, doc } = await connect(page, [lesson('Local')], false)
  const search = page.getByLabel('Search Breakdowns')
  await search.fill('Owner turn')
  await drive.upload({ id: 'Owner', data: file(lesson('Entirely different')) }, signal)
  await choose(page, 'Owner', 'Delete')
  await expect(page.getByRole('alert')).toContainText('changed in Drive since this page loaded it, so it was not deleted')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.locator('details[open]')).toHaveCount(0)
  expect(doc('Owner').trashed).toBeFalsy()
  // The new content doesn't match, so the message says how to find the tile.
  await expect(page.getByRole('alert')).toContainText('Clear the search to check it')
  await search.fill('')
  // Reviewed now, so the same action goes ahead.
  await choose(page, 'Entirely different', 'Delete')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(tile(page, 'Entirely different')).toHaveCount(0)
  expect(doc('Owner').trashed).toBe(true)
})

test('deleting a local Breakdown ends its pending save, and one being saved cannot be deleted', async ({ page }) => {
  const me = account('me', 'me@example.test')
  await fakeDriveApi(page, { me })
  await seedStorage(page, { plans: [lesson('Ready'), lesson('Slow')], library: [] })
  await page.goto('')
  await choose(page, 'Ready', 'Save to Google Drive')
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.getByText('Connected. Select Save to Google Drive to continue.')).toBeVisible()
  await choose(page, 'Ready', 'Delete')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(tile(page, 'Ready')).toHaveCount(0)
  await expect(page.locator('.save-row')).toBeHidden()
  // A save keeps the browser copy while another local change is still being stored.
  await expect(page.locator('.status')).toHaveText('Saved on this browser')

  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const upload = me.drive.upload.bind(me.drive)
  me.drive.upload = async (...args) => { await gate; return upload(...args) }
  await choose(page, 'Slow', 'Save to Google Drive')
  await page.getByRole('dialog').getByRole('button', { name: 'Save to Drive' }).click()
  await expect(page.getByText('Saving Breakdown…')).toBeVisible()
  await tile(page, 'Slow').locator('summary').click()
  await expect(tile(page, 'Slow').getByRole('button', { name: 'Delete' })).toBeDisabled()
  await expect(tile(page, 'Slow').getByRole('button', { name: 'Delete' })).toContainText('It is being saved to Google Drive.')
  release()
  await expect(page.locator('.drive .card-link h2')).toHaveText(['Slow'])
  await expect(page.locator('.local .grid .card-link')).toHaveCount(0)
  expect(me.drive.files.filter(item => item.name.endsWith('.breakdown')).map(item => item.name)).toEqual(['Slow.breakdown'])
})

test('a local Breakdown deleted in another tab is not saved, and one deleted during the upload is not said to be kept', async ({ page, context }) => {
  const { me, drive } = await connect(page, [lesson('First'), lesson('Second')], false)
  const other = await context.newPage()
  await installFakeSignIn(other)
  // It reconnects from the sign-in this browser remembers.
  await fakeDriveApi(other, { me })
  await other.goto('')
  const removeThere = async (title: string) => {
    await choose(other, title, 'Delete')
    await other.getByRole('dialog').getByRole('button', { name: 'Delete Breakdown' }).click()
    await expect(page.locator('.local .grid').getByRole('heading', { name: title })).toHaveCount(0)
  }
  const saved = () => drive.files.filter(item => ['First.breakdown', 'Second.breakdown'].includes(item.name)).map(item => item.name)
  await choose(page, 'First', 'Save to Google Drive')
  const confirm = page.getByRole('dialog').getByRole('button', { name: 'Save to Drive' })
  await expect(confirm).toBeVisible()
  await removeThere('First')
  await confirm.click()
  await expect(page.getByText('This Breakdown was deleted, so it was not saved to Drive.')).toBeVisible()
  await page.getByRole('dialog', { name: 'Not saved to Google Drive' }).getByRole('button', { name: 'OK' }).click()
  expect(saved()).toEqual([])

  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const upload = drive.upload.bind(drive)
  drive.upload = async (...args) => { await gate; return upload(...args) }
  await choose(page, 'Second', 'Save to Google Drive')
  await confirm.click()
  await expect(page.getByText('Saving Breakdown…')).toBeVisible()
  await removeThere('Second')
  release()
  await expect(page.locator('.drive').getByRole('heading', { name: 'Second' })).toBeVisible()
  await expect(page.locator('.save-row')).toBeHidden()
  expect(saved()).toEqual(['Second.breakdown'])
})

test('a local Breakdown edited in another tab during its upload is kept, and the save says so', async ({ page, context }) => {
  const { me, drive } = await connect(page, [lesson('Local')], false)
  const other = await context.newPage()
  await installFakeSignIn(other)
  await fakeDriveApi(other, { me })
  await other.goto('#/breakdown/Local')
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const upload = drive.upload.bind(drive)
  drive.upload = async (...args) => { await gate; return upload(...args) }
  await choose(page, 'Local', 'Save to Google Drive')
  await page.getByRole('dialog').getByRole('button', { name: 'Save to Drive' }).click()
  await expect(page.getByText('Saving Breakdown…')).toBeVisible()
  await other.getByLabel('Breakdown title').fill('Edited there')
  await other.getByLabel('Breakdown title').blur()
  const local = page.locator('.local .grid')
  await expect(local.getByRole('heading', { name: 'Edited there' })).toBeVisible()
  release()
  await expect(page.getByText('The browser copy was kept because it changed')).toBeVisible()
  await expect(local.getByRole('heading', { name: 'Edited there' })).toBeVisible()
})

test('a listing requested before a deletion does not bring the tile back, also not from memory', async ({ page }) => {
  const { drive, docs, doc } = await connect(page, [], false)
  const course = drive.seedFolder(docs.id, 'Course', true)
  await drive.upload({ id: 'nested', create: { parent: course.id, name: 'Nested.breakdown' }, data: file(lesson('Nested')) }, signal)
  // By address: a tile that comes back has no preview, so its heading is the file name.
  const nested = page.locator('.card-link[href*="nested"]')
  const enter = () => page.getByText('Course', { exact: true }).click()
  const up = () => page.getByRole('navigation', { name: 'Drive folders' }).getByText('Breakdowns').click()
  await page.getByRole('button', { name: 'Refresh' }).click()
  await enter()
  await expect(nested).toBeVisible()
  await up()
  await expect(tile(page, 'Owner')).toBeVisible()

  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const list = drive.list.bind(drive)
  let answered = 0
  drive.list = async (parent, ...rest) => {
    // Drive's answer is a snapshot. The fake returns its live files.
    const answer = structuredClone(await list(parent, ...rest))
    if (parent === course.id) { await gate; answered++ }
    return answer
  }
  await enter()
  await choose(page, 'Nested', 'Delete')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(nested).toHaveCount(0)
  expect(doc('nested').trashed).toBe(true)
  release()
  await expect.poll(() => answered).toBe(1)
  await page.waitForTimeout(200)
  await expect(nested).toHaveCount(0)
  await up()
  await expect(tile(page, 'Owner')).toBeVisible()
  drive.listError = new DriveError('Unavailable')
  await enter()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(nested).toHaveCount(0)

  // Restored in Drive: a listing requested after that shows it again.
  drive.listError = undefined
  doc('nested').trashed = false
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(tile(page, 'Nested')).toBeVisible()
})

test('a listing requested before a move does not put the Breakdown back in the folder it left', async ({ page }) => {
  const { drive, docs, doc } = await connect(page, [], false)
  const course = drive.seedFolder(docs.id, 'Course', true)
  await drive.upload({ id: 'nested', create: { parent: course.id, name: 'Nested.breakdown' }, data: file(lesson('Nested')) }, signal)
  const nested = page.locator('.card-link[href*="nested"]')
  const enter = () => page.getByText('Course', { exact: true }).click()
  const up = () => page.getByRole('navigation', { name: 'Drive folders' }).getByText('Breakdowns').click()
  await page.getByRole('button', { name: 'Refresh' }).click()
  await enter()
  await expect(nested).toBeVisible()
  await up()
  await expect(tile(page, 'Owner')).toBeVisible()

  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const list = drive.list.bind(drive)
  let answered = 0
  drive.list = async (parent, ...rest) => {
    // Drive's answer is a snapshot. The fake returns its live files.
    const answer = structuredClone(await list(parent, ...rest))
    if (parent === course.id) { await gate; answered++ }
    return answer
  }
  await enter()
  await choose(page, 'Nested', 'Move to folder')
  await up()
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(nested).toBeVisible()
  expect(doc('nested').parents).toEqual([docs.id])
  release()
  await expect.poll(() => answered).toBe(1)
  await page.waitForTimeout(200)
  drive.listError = new DriveError('Unavailable')
  await enter()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(nested).toHaveCount(0)
})

for (const [name, back] of [['to a second folder', false], ['back again', true]] as const) {
  test(`a listing requested before two moves, ${name}, shows the Breakdown only where it ended up`, async ({ page }) => {
    const { drive, docs, doc } = await connect(page, [], false)
    const course = drive.seedFolder(docs.id, 'Course', true)
    const other = drive.seedFolder(docs.id, 'Other', true)
    await drive.upload({ id: 'nested', create: { parent: course.id, name: 'Nested.breakdown' }, data: file(lesson('Nested')) }, signal)
    const nested = page.locator('.card-link[href*="nested"]')
    const enter = (folder: string) => page.locator('.folders').getByText(folder, { exact: true }).click()
    const up = () => page.getByRole('navigation', { name: 'Drive folders' }).getByText('Breakdowns').click()
    const moveHere = page.getByRole('button', { name: 'Move here' })
    await page.getByRole('button', { name: 'Refresh' }).click()
    await enter('Course')
    await expect(nested).toBeVisible()
    await up()
    await expect(tile(page, 'Owner')).toBeVisible()

    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const list = drive.list.bind(drive)
    let held = 0
    let answered = 0
    drive.list = async (parent, ...rest) => {
      const answer = structuredClone(await list(parent, ...rest))
      if (parent === course.id && !held++) { await gate; answered++ }
      return answer
    }
    await enter('Course')
    await expect.poll(() => held).toBe(1)
    await choose(page, 'Nested', 'Move to folder')
    await up()
    await moveHere.click()
    await expect(moveHere).toHaveCount(0)
    await expect(nested).toBeVisible()
    await choose(page, 'Nested', 'Move to folder')
    await enter(back ? 'Course' : 'Other')
    await moveHere.click()
    await expect(moveHere).toHaveCount(0)
    await expect(nested).toBeVisible()
    expect(doc('nested').parents).toEqual([back ? course.id : other.id])
    await up()
    await expect(tile(page, 'Owner')).toBeVisible()
    await expect(nested).toHaveCount(0)
    release()
    await expect.poll(() => answered).toBe(1)
    await page.waitForTimeout(200)
    drive.listError = new DriveError('Unavailable')
    await enter('Course')
    await expect(page.getByRole('alert')).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Drive folders' }).getByText('Course')).toBeVisible()
    await expect(nested).toHaveCount(back ? 1 : 0)
  })
}

test('only Breakdowns count towards showing the search', async ({ page }) => {
  await connect(page, [lesson('One'), lesson('Two'), lesson('Three')])
  const search = page.getByLabel('Search Breakdowns')
  await expect(search).toBeVisible()
  await page.getByRole('button', { name: 'Videos', exact: true }).click()
  await expect(page.getByText('Clip.webm')).toBeVisible()
  await expect(search).toHaveCount(0)
})
