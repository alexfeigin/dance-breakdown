import type { Page } from '@playwright/test'
import type { DriveFile } from '../src/lib/drive/drive'
import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { driveDocument } from '../src/lib/migration/__tests__/oldFormats'
import { connect, hold, installFakePicker, person, pickerWindows, reader, useDrive, type Person } from './fakeGoogle'
import { choose, expect, secondVideo, storedVersions, test, tile } from './fixtures'

const breakdown = makeBreakdown({ title: 'Feedback', patterns: [makeSegment({ title: 'Turn' })], video: { kind: 'drive', id: 'clip' } })

/** Someone whose Drive has a Breakdown with a Video. */
async function teacher() {
  const ana = person('ana')
  await ana.saveVideo('clip')
  await ana.save('feedback', breakdown)
  return ana
}
/** Who can open a file besides its owner, and how. */
const access = async (owner: Person, id: string) =>
  Object.fromEntries((await owner.drive.permissions(owner.file(id))).map(grant => [grant.emailAddress, grant.role]))

async function openShare(page: Page, ana: Person) {
  await useDrive(page, ana)
  await page.goto('#/drive/feedback')
  await connect(page, ana)
  await expect(page.locator('video')).toBeVisible()
  await page.getByRole('button', { name: 'Share', exact: true }).click()
  return page.getByRole('dialog', { name: 'Share Breakdown' })
}

/** A recipient whose Drive has nothing of the teacher's until `approve`. */
async function recipient(document?: string) {
  const ben = person('ben')
  await ben.saveVideo('clip')
  await (document ? ben.putDocument('feedback', 'Feedback.breakdown', document) : ben.save('feedback', breakdown))
  const files = ['feedback', 'clip'].map(id => Object.assign(ben.file(id), reader) as DriveFile)
  const revoke = () => { ben.drive.files = ben.drive.files.filter(file => !files.includes(file)) }
  return { ben, revoke, approve: () => { ben.drive.files.push(...files) } }
}

test('sharing gives access to the chosen files, says when half of it failed, and can be undone', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const ana = await teacher()
  const dialog = await openShare(page, ana)
  await dialog.getByRole('button', { name: 'Copy link' }).click()
  await expect(dialog.getByText('App link copied. Access unchanged.')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/#\/drive\/feedback\?video=clip$/)

  ana.drive.deniedShares.add('clip')
  await dialog.getByLabel('Email').fill('ben@example.test')
  await dialog.getByLabel('Role').selectOption('Editor')
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog.getByText('Video: Access unconfirmed')).toBeVisible()
  expect([await access(ana, 'feedback'), await access(ana, 'clip')]).toEqual([{ 'ben@example.test': 'writer' }, {}])
  ana.drive.deniedShares.clear()
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog.getByText('Video: Viewer granted')).toBeVisible()
  expect([await access(ana, 'feedback'), await access(ana, 'clip')]).toEqual([{ 'ben@example.test': 'writer' }, { 'ben@example.test': 'reader' }])

  await dialog.getByRole('button', { name: 'Editor access for ben@example.test on Feedback.breakdown' }).click()
  await dialog.getByRole('button', { name: 'Make Viewer' }).click()
  await expect(dialog.getByText('Role changed.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Viewer access for ben@example.test on Feedback.breakdown' }).click()
  await dialog.getByRole('button', { name: 'Remove access' }).click()
  await expect(dialog.getByText('Grant removed. Other files unchanged.')).toBeVisible()
  expect([await access(ana, 'feedback'), await access(ana, 'clip')]).toEqual([{}, { 'ben@example.test': 'reader' }])
})

test('sharing without the Video leaves its access alone', async ({ page }) => {
  const ana = await teacher()
  ana.drive.grants.set('clip', [{ id: 'cleo', type: 'user', role: 'reader', emailAddress: 'cleo@example.test' }])
  const dialog = await openShare(page, ana)
  await dialog.getByLabel('Email').fill('ben@example.test')
  await dialog.getByRole('checkbox', { name: /Include Video/ }).uncheck()
  await expect(dialog.getByText('Video access stays unchanged.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Share', exact: true }).click()
  await expect(dialog.getByText('ben@example.test')).toBeVisible()
  expect(await access(ana, 'feedback')).toEqual({ 'ben@example.test': 'reader' })

  // A Video that can't be shared needs a choice of its own.
  ana.file('clip').capabilities!.canShare = false
  await dialog.getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog.getByText(/^Video sharing unavailable/)).toBeVisible()
  await dialog.getByLabel('Email').fill('dana@example.test')
  await dialog.getByRole('button', { name: 'Share without Video' }).click()
  await expect(dialog.getByText('dana@example.test')).toBeVisible()
  expect(await access(ana, 'clip')).toEqual({ 'cleo@example.test': 'reader' })

  // One that was attached since the dialog opened isn't included by itself.
  ana.file('clip').capabilities!.canShare = true
  await dialog.getByRole('button', { name: 'Refresh' }).click()
  await dialog.getByRole('checkbox', { name: /Include Video/ }).check()
  await ana.saveVideo('newer')
  await ana.save('feedback', { ...breakdown, video: { kind: 'drive', id: 'newer' } })
  await dialog.getByRole('button', { name: 'Refresh' }).click()
  await expect(dialog.getByRole('link', { name: 'newer.webm' })).toBeVisible()
  await expect(dialog.getByRole('checkbox', { name: /Include Video/ })).not.toBeChecked()
})

test('a recipient approves both files once and finds the Breakdown again in any browser', async ({ page, anotherBrowser }) => {
  // The teacher saved it with an earlier version of the app, and hasn't opened it since.
  const old = driveDocument.text.replace('"title":"Routine"', '"title":"Feedback"').replace(',"resourceKey":"clip-key"', '')
  const { ben, approve, revoke } = await recipient(old)
  revoke()
  await useDrive(page, ben)
  await page.goto('#/drive/feedback?video=clip')
  await installFakePicker(page, [['clip'], ['feedback', 'clip']])
  await connect(page, ben)
  const authorize = page.getByRole('button', { name: 'Authorize Breakdown and Video' })
  await authorize.click()
  await expect(page.getByText('The Video is authorized. Now authorize the Breakdown to open it.')).toBeVisible()
  approve()
  await authorize.click()
  await expect(page.getByRole('heading', { name: 'Feedback', exact: true })).toBeVisible()
  await expect(page.locator('video')).toBeVisible()
  expect((await pickerWindows(page)).at(-1)).toMatchObject({ ids: ['feedback', 'clip'], multiple: true })

  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await expect(tile(page, 'Feedback')).toBeVisible()
  const phone = await anotherBrowser()
  await useDrive(phone, ben)
  await phone.goto('')
  await connect(phone, ben)
  await expect(phone.getByRole('heading', { name: 'Shared with you' })).toBeVisible()
  await expect(tile(phone, 'Feedback')).toBeVisible()
  // Only someone who may edit it can bring it up to date. Until then the version report says so.
  await tile(phone, 'Feedback').getByRole('link').click()
  await expect(phone.getByRole('article')).toContainText('Whip')
  for (const browser of [page, phone]) {
    await expect.poll(async () => (await storedVersions(browser))['Drive document']).toEqual({ 'earlier version, readOnly': 1 })
  }
  expect((await storedVersions(phone))['the one on this page']).toEqual({ 'earlier version, readOnly': 1 })
  expect(ben.sent).toEqual([])
  expect(await ben.bytes('feedback')).toBe(old)
})

test('a shared Breakdown stays hidden until Drive confirms access, and goes when access ends', async ({ page }) => {
  const { ben, revoke } = await recipient()
  await useDrive(page, ben)
  await page.goto('')
  await connect(page, ben)
  await expect(tile(page, 'Feedback')).toBeVisible()
  await expect(tile(page, 'Feedback')).toContainText('Turn')

  const release = hold(ben)
  await choose(tile(page, 'Feedback'), 'Actions for Feedback.breakdown', 'View mode')
  await expect(page.getByText('Opening Breakdown…')).toBeVisible()
  await expect(page.getByRole('article')).toHaveCount(0)
  release()
  await expect(page.getByRole('article')).toContainText('Turn')

  revoke()
  await expect(page.getByText('Feedback')).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('This Breakdown is no longer available to you.')).toBeVisible()
  await expect(page.getByText('Turn')).toHaveCount(0)
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(tile(page, 'Feedback')).toHaveCount(0)
})

test('a replaced Video is shared only after a yes', async ({ page }) => {
  const ana = await teacher()
  ana.file('feedback').shared = true
  const ben = { id: 'ben', type: 'user', role: 'reader', emailAddress: 'ben@example.test' }
  ana.drive.grants.set('feedback', [ben])
  await useDrive(page, ana)
  await page.goto('#/drive/feedback')
  await connect(page, ana)
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByRole('button', { name: 'Change Video' }).click()
  await page.getByLabel('Upload Video').setInputFiles(secondVideo)
  await page.getByRole('dialog').getByRole('button', { name: 'Save Video' }).click()
  await page.getByRole('dialog', { name: 'Keep the previous Video?' }).getByRole('button', { name: 'Keep Video' }).click()
  const dialog = page.getByRole('dialog', { name: 'Share the new Video?' })
  await expect(dialog.getByText('Video access is unchanged.')).toBeVisible()
  const replacement = ana.drive.files.find(file => file.name === 'second.webm')!.id
  expect(await access(ana, replacement)).toEqual({})
  // Their access to the Breakdown can end while this is on screen.
  const offer = dialog.getByRole('button', { name: 'Share Video as Viewer' })
  await expect(offer).toBeEnabled()
  ana.drive.grants.set('feedback', [])
  await offer.click()
  await expect(dialog.getByText('Recipient or Breakdown changed.')).toBeVisible()
  expect(await access(ana, replacement)).toEqual({})
  ana.drive.grants.set('feedback', [ben])
  await dialog.getByRole('button', { name: 'Refresh' }).click()
  await offer.click()
  await expect(dialog.getByText('Video: Viewer granted')).toBeVisible()
  expect(await access(ana, replacement)).toEqual({ 'ben@example.test': 'reader' })
})
