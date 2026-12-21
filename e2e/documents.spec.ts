import { readFile } from 'node:fs/promises'
import { downloadFrom, expect, importFile, openMenu, readDownload, seedStorage, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, installFakeSignIn } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'

const grant = { token: 'owner', expiresIn: 3600 }

for (const recording of [true, false]) {
  test('export to private Drive and reopen in a fresh browser ' + (recording ? 'with video' : 'without video'), async ({ page, browser, baseURL }) => {
    const owner = account('owner', 'owner@example.test')
    const plan = makeBreakdown({
      title: 'Practice', description: 'Review', song: 'Song', bpm: 88,
      video: recording ? { kind: 'local', fileName: 'practice.webm' } : null,
      patterns: [
        makePattern({ title: 'Free form', timestamp: 0, notes: 'Step', leaders: 'Lead left', followers: 'Follow right' }),
        makePattern({ title: 'Sugar push', timestamp: 3.5 }),
      ],
    })
    await seedStorage(page, { plans: [plan] })
    await fakeDriveApi(page, { owner })
    await page.goto('')
    await page.locator('.card-link').click()
    await openMenu(page, 'More')
    const backup = await downloadFrom(page, () => page.getByText('Export breakdown file (.json)').click())
    await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
    await importFile(page, 'practice.json', await readDownload(backup))
    await page.locator('.card-link').first().click()
    const save = page.getByRole('button', { name: 'Save to Google Drive' })
    await save.click()
    await answerSignIn(page, grant)
    if (recording) {
      await save.click()
      await expect(page.getByText(/Re-open video below/)).toBeVisible()
      await page.getByLabel('Re-open video').setInputFiles({ name: 'practice.webm', mimeType: 'video/webm', buffer: await readFile('e2e/practice.webm') })
    }
    await save.click()
    await page.getByRole('dialog').getByText('Cancel').click()
    expect(owner.drive.contents.size).toBe(0)
    await save.click()
    await page.getByRole('dialog').getByText('Save to Drive').click()
    await expect(page.getByRole('button', { name: 'Edit breakdown' })).toBeVisible()
    await page.getByText('All Breakdowns').click()
    await expect(page.locator('.page > .grid .card-link')).toHaveCount(1)
    await page.reload()
    await expect(page.locator('.page > .grid .card-link')).toHaveCount(1)
    const fresh = await browser.newContext({ baseURL, viewport: page.viewportSize() })
    try {
      const other = await fresh.newPage()
      await installFakeSignIn(other)
      await fresh.route('**/*', route => new URL(route.request().url()).host === new URL(baseURL!).host ? route.continue() : route.abort())
      await fakeDriveApi(other, { owner })
      await other.goto('')
      await other.getByText('Open from Google Drive').click()
      await answerSignIn(other, grant)
      await other.locator('.drive .card-link').click()
      await expect(other.getByText('Lead left')).toBeVisible()
      await expect(other.getByText('Follow right')).toBeVisible()
      await expect(other.locator('.card .time')).toHaveText(/0:00/)
      await other.getByLabel('Next pattern').click()
      await expect(other.getByText('Sugar push')).toBeVisible()
      await expect(other.locator('.card .time')).toHaveText(/0:03/)
      if (recording) {
        await other.getByText('Play from here').click()
        await expect.poll(() => other.locator('video').evaluate(v => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(3.5)
        await other.getByLabel('Playback speed').selectOption('0.75')
        await other.getByText('Mirror').click()
        await expect(other.locator('.stage')).toHaveClass(/mirrored/)
      }
      await other.getByText('Edit breakdown').click()
      await expect(other.getByText('Save changes')).toBeDisabled()
      if (recording) {
        await expect(other.locator('.time-chip')).toHaveText(['00:00.00', '00:03.50'])
        await other.getByLabel('Loop this pattern').first().click()
        await expect(other.getByLabel('Stop looping this pattern')).toBeVisible()
        await other.getByLabel('Stop looping this pattern').click()
        await other.getByText('Cut times').click()
        await other.getByText('Done', { exact: true }).click()
      }
      await other.getByLabel('Breakdown title').fill('Edited')
      await other.getByText('All Breakdowns').click()
      await other.getByRole('dialog').getByText('Cancel').click()
      await expect(other.getByLabel('Breakdown title')).toHaveValue('Edited')
      await other.getByText('Save changes').click()
      await expect(other.getByText('Save changes')).toBeDisabled()
      await other.getByText('All Breakdowns').click()
      const doc = owner.drive.files.find(item => item.name === 'Practice.breakdown')!
      doc.capabilities!.canEdit = false
      if (recording) owner.drive.files.find(item => item.name === 'practice.webm')!.capabilities!.canDownload = false
      await other.locator('.drive .card-link').click()
      await expect(other.getByRole('heading', { name: 'Edited' })).toBeVisible()
      await expect(other.getByText('Edit breakdown')).toHaveCount(0)
      await expect(other.getByText('Lead left')).toBeVisible()
      if (recording) await expect(other.getByText('Retry video')).toBeVisible()
      expect(owner.drive.contents.size).toBe(recording ? 2 : 1)
    } finally { await fresh.close() }
  })
}

test('a concurrent local edit survives a successful Drive write and reload', async ({ page }) => {
  const owner = account('owner', 'owner@example.test')
  const original = makeBreakdown({ title: 'Original' })
  await seedStorage(page, { plans: [original] })
  await fakeDriveApi(page, { owner })
  await page.goto('')
  await page.getByText('Open from Google Drive').click()
  await answerSignIn(page, grant)
  await expect(page.getByText(owner.email)).toBeVisible()
  await page.locator('.card-link').click()

  let resolve!: () => void
  const promise = new Promise<void>(release => { resolve = release })
  const upload = owner.drive.upload.bind(owner.drive)
  owner.drive.upload = async (...args) => {
    const result = await upload(...args)
    await promise
    return result
  }
  await page.getByText('Save to Google Drive').click()
  await page.getByRole('dialog').getByText('Save to Drive').click()
  await expect.poll(() => owner.drive.contents.size).toBe(1)
  await page.getByLabel('Breakdown title').fill('New local title')
  await expect(page.getByText('Saved on this browser')).toBeVisible()
  resolve()
  await expect(page.getByText(/browser copy was kept/)).toContainText('Saving changes from this browser copy creates a new Drive document.')
  await page.reload()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('New local title')
  const data = [...owner.drive.contents.values()][0]
  expect(JSON.parse(await data.text()).plans[0].title).toBe('Original')
  await page.getByText('Save to Google Drive').click()
  await answerSignIn(page, grant)
  await page.getByText('Save to Google Drive').click()
  await page.getByRole('dialog').getByText('Save to Drive').click()
  await expect(page.getByText('Edit breakdown')).toBeVisible()
  expect(owner.drive.files.filter(item => item.name.endsWith('.breakdown')).map(item => item.name))
    .toEqual(['Original.breakdown', 'New local title.breakdown'])
})
