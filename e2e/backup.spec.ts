import { makeBreakdown, makePattern } from '../src/lib/seed'
import { connect, refuseSaves, person, useDrive } from './fakeGoogle'
import {
  breakIndexedDB, choose, downloadFrom, expect, expectPatterns, expectSaved, importFile, newFolder, openFolder, openMenu, openWith,
  place, practiceVideo, readDownload, seedStorage, test, tile,
} from './fixtures'

const lesson = (title: string, folder?: string[]) =>
  makeBreakdown({ title, folder, patterns: [makePattern({ title: 'Whip', notes: 'Stay low', timestamp: 2.5 })] })

test('a backup restores everything after a reset', async ({ page }) => {
  const ana = person('ana')
  await ana.save('routine', lesson('Routine'))
  await useDrive(page, ana)
  await openWith(page, [lesson('Turn', ['Lessons'])])
  const local = place(page, 'On this browser')
  await newFolder(local, 'Empty')
  await page.goto('#/library')
  await page.getByLabel('New pattern name').fill('My own drill')
  await page.getByLabel('New pattern name').press('Enter')
  await page.goto('')
  await openMenu(page, 'Backup')
  const backup = await readDownload(await downloadFrom(page, () =>
    page.getByRole('button', { name: 'Export everything (.json)' }).click()))

  await connect(page, ana)
  await choose(page, 'Backup', 'Reset local data')
  await page.getByRole('dialog').getByRole('button', { name: 'Reset local data' }).click()
  await expect(page.getByText('No Local Breakdowns yet.')).toBeVisible()
  await expect(local.getByRole('button', { name: 'Lessons', exact: true })).toHaveCount(0)
  await connect(page, ana)
  await expect(tile(page, 'Routine')).toBeVisible()

  await importFile(page, 'backup.json', backup)
  await expect(local.getByRole('button', { name: 'Empty', exact: true })).toBeVisible()
  await openFolder(local, 'Lessons')
  await tile(page, 'Turn').getByRole('link').click()
  await expectPatterns(page, ['Whip'])
  await expect(page.getByLabel('Pattern notes')).toHaveValue('Stay low')
  await page.goto('#/library')
  await expect(page.getByRole('button', { name: 'Remove My own drill' })).toBeVisible()
})

test('a Breakdown moves to Drive with its folder and video, and stays here if that fails', async ({ page }) => {
  const ana = person('ana')
  await useDrive(page, ana)
  await openWith(page, [lesson('Turn', ['Lessons'])])
  const local = place(page, 'On this browser')
  await openFolder(local, 'Lessons')
  await tile(page, 'Turn').getByRole('link').click()
  await openMenu(page, 'Add video')
  await page.getByLabel('Open a video from this device…').setInputFiles(practiceVideo)
  await expectSaved(page)
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await connect(page, ana)
  const saveToDrive = async (answer: string) => {
    await choose(tile(page, 'Turn'), 'Actions for Turn', 'Save to Google Drive')
    const dialog = page.getByRole('dialog', { name: 'Save to Google Drive?' })
    await expect(dialog).toContainText('Save “Turn” to “Breakdowns / Lessons” in ana@example.test?')
    await dialog.getByRole('button', { name: answer }).click()
  }
  await saveToDrive('Cancel')
  expect(ana.names()).toEqual([])

  const allowSaves = await refuseSaves(page)
  await saveToDrive('Save to Drive')
  await expect(page.getByText(/Browser copy kept\./)).toBeVisible()
  await expect(tile(page, 'Turn')).toBeVisible()
  await allowSaves()
  await saveToDrive('Save to Drive')
  await expect(page.getByText('Saved to Google Drive')).toBeVisible()
  await expect(tile(page, 'Turn')).toHaveCount(0)

  const folder = ana.drive.files.filter(file => file.name === 'Lessons')
  expect(folder).toHaveLength(1)
  const saved = ana.drive.files.filter(file => file.name === 'Turn.breakdown')
  expect(saved.map(file => file.parents)).toEqual([[folder[0].id]])
  const video = ana.drive.files.find(file => file.name === 'practice.webm')!
  expect(video.parents).toEqual([ana.videos.id])
  expect(await ana.saved(saved[0].id)).toMatchObject({
    title: 'Turn', video: { kind: 'drive', id: video.id }, patterns: [{ title: 'Whip', notes: 'Stay low', timestamp: 2.5 }],
  })
  await openFolder(place(page, 'Google Drive'), 'Lessons')
  await expect(tile(page, 'Turn')).toBeVisible()
})

test('with the browser’s database broken, the latest edits can be downloaded and imported elsewhere', async ({ page, anotherBrowser }) => {
  await breakIndexedDB(page)
  await seedStorage(page, { local: { 'wcs-sequence-planner:pending': JSON.stringify({ plans: [lesson('Latest edits')], library: [] }) } })
  await page.goto('')
  await expect(page.getByRole('heading', { name: 'Couldn’t read your local data' })).toBeVisible()
  const backup = await readDownload(await downloadFrom(page, () => page.getByRole('button', { name: 'Download backup' }).click()))
  // It is offered again after a reload.
  await page.getByRole('button', { name: 'Reload' }).click()
  await expect(page.getByRole('button', { name: 'Download backup' })).toBeVisible()

  const other = await anotherBrowser()
  await other.goto('')
  await importFile(other, 'pending-backup.json', backup)
  await tile(other, 'Latest edits').getByRole('link').click()
  await expectPatterns(other, ['Whip'])
})
