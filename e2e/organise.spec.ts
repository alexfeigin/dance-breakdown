import { makeBreakdown, makePattern } from '../src/lib/seed'
import { connect, expectSynced, person, reader, refuseSaves, useDrive } from './fakeGoogle'
import { anotherTab, choose, downloadFrom, expect, expectSaved, newFolder, openFolder, openWith, place, readDownload, test, tile } from './fixtures'

const lesson = (title: string, folder?: string[]) =>
  makeBreakdown({ title, folder, patterns: [makePattern({ title: title + ' turn' })] })

test('Breakdowns and folders on this browser are moved, and stay there after a reload', async ({ page }) => {
  await openWith(page, [lesson('Turn'), lesson('Spin')])
  const local = place(page, 'On this browser')
  await newFolder(local, 'Lessons')
  await newFolder(local, 'Archive')
  await choose(tile(page, 'Turn'), 'Actions for Turn', 'Move to folder')
  await expect(page.getByRole('button', { name: 'Move here' })).toBeDisabled()
  await openFolder(local, 'Lessons')
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(tile(page, 'Turn')).toBeVisible()
  await expect(tile(page, 'Spin')).toHaveCount(0)

  // The folder goes into another one, with the Breakdown in it.
  await openFolder(local, 'On this browser')
  await choose(local, 'Actions for Lessons', 'Move to folder')
  await openFolder(local, 'Archive')
  await page.getByRole('button', { name: 'Move here' }).click()
  await openFolder(local, 'Lessons')
  await expect(tile(page, 'Turn')).toBeVisible()
  await expectSaved(page)
  await page.reload()
  await expect(local.getByRole('navigation', { name: 'Local folders' })).toHaveText(/On this browser\s*Archive\s*Lessons/)
  await expect(tile(page, 'Turn')).toBeVisible()

  // A new Breakdown starts in the open folder. A name that is taken is refused.
  await page.getByRole('button', { name: 'Create on this browser' }).click()
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await expect(tile(page, 'New Breakdown')).toBeVisible()
  await openFolder(local, 'On this browser')
  await expect(tile(page, 'Spin')).toBeVisible()
  await expect(tile(page, 'New Breakdown')).toHaveCount(0)
  await newFolder(local, 'archive')
  await expect(local.getByRole('alert')).toHaveText('There is already a folder named “archive” here.')
})

test('Breakdowns and folders in Drive are moved, and a move out of a shared folder says so', async ({ page }) => {
  const ana = person('ana')
  const course = ana.drive.seedFolder(ana.breakdowns.id, 'Course', true)
  course.shared = true
  await ana.save('turn', lesson('Turn'), course.id)
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  const drive = place(page, 'Google Drive')
  await newFolder(drive, 'Private')
  await openFolder(drive, 'Course')
  await choose(tile(page, 'Turn'), 'Actions for Turn.breakdown', 'Move to folder')
  await openFolder(drive.getByRole('navigation', { name: 'Drive folders' }), 'Breakdowns')
  await openFolder(drive, 'Private')
  await expect(drive.getByText('through “Course”')).toBeVisible()
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(tile(page, 'Turn')).toBeVisible()
  const target = ana.drive.files.find(file => file.name === 'Private')!
  expect(ana.file('turn').parents).toEqual([target.id])

  await openFolder(drive.getByRole('navigation', { name: 'Drive folders' }), 'Breakdowns')
  await choose(drive, 'Actions for Private', 'Move to folder')
  await openFolder(drive, 'Course')
  await expect(drive.getByText('People with access to “Course” will gain access to it.')).toBeVisible()
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(drive.getByRole('button', { name: 'Private', exact: true })).toBeVisible()
  expect(target.parents).toEqual([course.id])
})

test('one search finds Breakdowns on this browser, in Drive and shared by others', async ({ page }) => {
  const ana = person('ana')
  await ana.save('routine', lesson('Routine'))
  await ana.save('feedback', lesson('Feedback'))
  Object.assign(ana.file('feedback'), reader)
  await useDrive(page, ana)
  await openWith(page, [lesson('Whip', ['Lessons', 'Week 2']), lesson('Tuck')])
  await connect(page, ana)
  await expect(tile(page, 'Feedback')).toBeVisible()
  const search = page.getByLabel('Search Breakdowns')
  for (const title of ['Whip', 'Routine', 'Feedback']) {
    await search.fill(title.toUpperCase() + ' turn')
    await expect(page.getByRole('heading', { name: /^(Whip|Tuck|Routine|Feedback)$/ })).toHaveText([title])
  }
  await expect(page.getByText('Folders inside it aren’t searched.')).toBeVisible()
  await search.fill('whip')
  await expect(tile(page, 'Whip')).toContainText('Lessons / Week 2')
  await search.fill('')
  await expect(tile(page, 'Tuck')).toBeVisible()
  await expect(tile(page, 'Whip')).toHaveCount(0)
})

test('the menu of a tile acts on that Breakdown, and deletes only the version on screen', async ({ page }) => {
  const ana = person('ana')
  await ana.save('routine', lesson('Routine'))
  await ana.save('warmup', lesson('Warmup'))
  await ana.save('feedback', lesson('Feedback'))
  Object.assign(ana.file('feedback'), reader)
  await ana.drive.upload({ id: 'broken', create: { parent: ana.breakdowns.id, name: 'Broken.breakdown' }, data: new Blob([], { type: 'application/json' }) }, new AbortController().signal)
  const course = ana.drive.seedFolder(ana.breakdowns.id, 'Course', true)
  await useDrive(page, ana)
  await openWith(page, [lesson('Local')])
  await connect(page, ana)
  const act = (title: string, action: string) =>
    choose(tile(page, title), 'Actions for ' + title + (title.startsWith('Local') ? '' : '.breakdown'), action)

  await act('Local', 'Duplicate')
  await expect(tile(page, 'Local (copy)')).toBeVisible()
  await act('Local (copy)', 'Delete')
  await expect(tile(page, 'Local (copy)')).toHaveCount(0)
  await expect(tile(page, 'Local')).toBeVisible()

  const exported = JSON.parse(await readDownload(await downloadFrom(page, () => act('Warmup', 'Export'))))
  expect(exported.plans[0]).toMatchObject({ title: 'Warmup', patterns: [{ title: 'Warmup turn' }] })
  await act('Warmup', 'Printable handout')
  await expect(page.getByRole('heading', { name: 'Warmup', exact: true })).toBeVisible()
  await page.goBack()

  // One that can't be read can still be deleted.
  await choose(page, 'Actions for Broken.breakdown', 'Delete')
  await expect(page.getByLabel('Actions for Broken.breakdown')).toHaveCount(0)
  expect(ana.file('broken').trashed).toBe(true)

  // A reader isn't offered what they have no right to.
  await tile(page, 'Feedback').getByLabel('Actions for Feedback.breakdown').click()
  await expect(tile(page, 'Feedback').getByRole('button')).toHaveText([/View mode/, /Printable handout/, /Duplicate/, /Export/, /Share/])
  await page.keyboard.press('Escape')

  // Another device changes one, and this browser has unsent edits of the other.
  await ana.save('warmup', lesson('Entirely different'))
  await act('Warmup', 'Delete')
  await expect(page.getByRole('alert')).toContainText('changed in Drive since this page loaded it, so it was not deleted')
  await expect(tile(page, 'Entirely different')).toBeVisible()
  const allowSaves = await refuseSaves(page)
  await act('Routine', 'Open')
  await page.getByLabel('Breakdown title').fill('Unsent')
  await page.getByLabel('Breakdown title').press('Enter')
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click()
  for (const action of ['Duplicate', 'Export', 'Share', 'Delete']) {
    await act('Routine', action)
    await expect(page.getByRole('alert')).toContainText('has unsaved edits in this browser')
  }
  // Nor does its folder go. Another device has moved it there.
  ana.file('routine').parents = [course.id]
  await choose(place(page, 'Google Drive'), 'Actions for Course', 'Delete')
  await expect(page.getByRole('alert')).toContainText('“Routine.breakdown” has unsaved edits in this browser')
  expect(course.trashed).toBeFalsy()
  ana.file('routine').parents = [ana.breakdowns.id]
  expect(ana.names()).toHaveLength(3)
  expect([ana.file('warmup').trashed, ana.file('routine').trashed]).toEqual([undefined, undefined])

  await allowSaves()
  await act('Routine', 'Open')
  await expectSynced(page)
  await page.getByRole('link', { name: 'All Breakdowns' }).click()

  // Another tab goes on editing: once with a save that the tile doesn't show, then with edits that Drive doesn't get.
  const other = await anotherTab(page, '#/drive/routine')
  await other.getByRole('button', { name: 'Edit Breakdown' }).click()
  const title = other.getByLabel('Breakdown title')
  await title.fill('Saved meanwhile')
  await title.press('Enter')
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Saved meanwhile')
  await expectSynced(other)
  await act('Unsent', 'Delete')
  await expect(page.getByRole('alert')).toContainText('changed in Drive since this page loaded it, so it was not deleted')
  await page.reload()
  const allowOther = await refuseSaves(other)
  await title.fill('Typed meanwhile')
  await title.press('Enter')
  await expect(other.getByRole('button', { name: 'Retry save' })).toBeVisible()
  await act('Saved meanwhile', 'Delete')
  await expect(page.getByRole('alert')).toContainText('has unsaved edits in this browser')
  expect(ana.file('routine').trashed).toBeFalsy()

  // A tab that is only open for editing hands over.
  await allowOther()
  await other.getByRole('button', { name: 'Retry save' }).click()
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Typed meanwhile')
  await expectSynced(other)
  await page.reload()
  await act('Typed meanwhile', 'Delete')
  await expect(tile(page, 'Typed meanwhile')).toHaveCount(0)
  await expect(title).toHaveCount(0)
  expect(ana.file('routine').trashed).toBe(true)
  expect(ana.file('warmup').trashed).toBeFalsy()
})
