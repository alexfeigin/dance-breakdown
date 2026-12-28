import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/seed'
import { connect, expectSynced, loseConnection, person, useDrive } from './fakeGoogle'
import { anotherTab, choose, expect, expectSegments, newFolder, openFolder, place, test, tile, message } from './fixtures'

const title = (page: Page) => page.getByLabel('Breakdown title')
const create = (page: Page) => page.getByRole('button', { name: 'Create in Google Drive' })
const answer = (page: Page, button: string) => page.getByRole('dialog').getByRole('button', { name: button, exact: true }).click()

/** Leaves the title, which is when Drive gets it. */
async function name(page: Page, text: string) {
  await title(page).fill(text)
  await title(page).press('Enter')
}

/** Ana's Drive with one Breakdown, open in the editor. */
async function openRoutine(page: Page) {
  const ana = person('ana')
  const breakdown = makeBreakdown({ title: 'Routine', patterns: [makeSegment({ title: 'Whip' })] })
  await ana.save('routine', breakdown)
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  await expect(title(page)).toHaveValue('Routine')
  return { ana, breakdown }
}

test('a new Breakdown becomes one file in Drive and opens in another browser', async ({ page, anotherBrowser }) => {
  const ana = person('ana')
  await useDrive(page, ana)
  await page.clock.install()
  await page.goto('')
  await connect(page, ana)
  await create(page).click()
  await expect(title(page)).toBeFocused()
  await page.keyboard.type('Sugar')
  await page.clock.runFor(4000)
  expect(ana.names(), 'before the title is left').toEqual([])
  await page.keyboard.press('Enter')
  await expectSynced(page)
  expect(ana.names()).toEqual(['Sugar.breakdown'])

  await name(page, 'Sugar push')
  await page.getByLabel('Song').fill('Lucy')
  await choose(page, '+ Add Segment', 'Blank Segment')
  await page.keyboard.type('Anchor')
  await page.keyboard.press('Enter')
  await expectSynced(page)
  expect(ana.names()).toEqual(['Sugar push.breakdown'])

  const phone = await anotherBrowser()
  await useDrive(phone, ana)
  await phone.goto('')
  await connect(phone, ana)
  await tile(phone, 'Sugar push').getByRole('link').click()
  await expect(phone.getByLabel('Song')).toHaveValue('Lucy')
  await expectSegments(phone, ['Anchor'])
  await name(phone, 'Sugar push, slower')
  await expectSynced(phone)
  // The first browser looks for changes every few seconds.
  await page.clock.runFor(3000)
  await expect(title(page)).toHaveValue('Sugar push, slower')
})

test('a new Breakdown that never reached Drive waits in the library', async ({ page }) => {
  const ana = person('ana')
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  await create(page).click()
  await expect(title(page)).toBeFocused()
  const reconnect = await loseConnection(page)
  await name(page, 'Sugar push')
  await expect(page.getByText('Not in Drive yet')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await expect(page.getByRole('dialog', { name: 'Leave with unsaved Drive edits?' })).toContainText('You can go on with it from the Google Drive section')
  await answer(page, 'Cancel')
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await answer(page, 'Leave')
  await reconnect()

  await page.getByRole('button', { name: 'Open Sugar push' }).click()
  await expect(title(page)).toHaveValue('Sugar push')
  await expectSynced(page)
  expect(ana.names()).toEqual(['Sugar push.breakdown'])

  // One that was left behind by closing the tab, and is not wanted.
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await newFolder(place(page, 'Google Drive'), 'Lessons')
  await openFolder(place(page, 'Google Drive'), 'Lessons')
  await create(page).click()
  await expect(title(page)).toBeFocused()
  await page.keyboard.type('Not wanted')
  await expect(title(page)).toHaveValue('Not wanted')
  const later = await anotherTab(page)
  const discard = later.getByRole('button', { name: 'Discard Not wanted' })
  await discard.click()
  await expect(later.getByRole('dialog')).toContainText('“Not wanted” is only in this browser.')
  await answer(later, 'Discard')
  await expect(later.getByText('Another tab is editing this Breakdown. Discard the draft there.')).toBeVisible()
  await page.close()
  await discard.click()
  await answer(later, 'Cancel')
  await later.getByRole('button', { name: 'Refresh' }).click()
  await expect(later.getByRole('button', { name: 'Refresh' })).toBeEnabled()
  // Its folder can't be deleted from under it.
  await openFolder(later.getByRole('navigation', { name: 'Drive folders' }), 'Breakdowns')
  await choose(later, 'Actions for Lessons', 'Delete')
  await expect(message(later, '“Not wanted” in this folder isn’t in Google Drive yet')).toBeVisible()
  expect(ana.names()).toContain('Lessons')
  await later.reload()
  await discard.click()
  await answer(later, 'Discard')
  await expect(discard).toHaveCount(0)
  await expect(tile(later, 'Sugar push')).toBeVisible()
  expect(ana.names()).toEqual(['Sugar push.breakdown', 'Lessons'])
})

test('edits made offline are saved when the connection returns, also after closing the tab', async ({ page }) => {
  await page.clock.install()
  const { ana } = await openRoutine(page)
  let reconnect = await loseConnection(page)
  await name(page, 'Written on the train')
  await expect(page.getByText('Unsaved edits')).toBeVisible()
  // With the clock stopped, only hearing about the connection can start the save.
  await page.clock.pauseAt(Date.now() + 60_000)
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeEnabled()
  await reconnect()
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Written on the train')
  await expectSynced(page)

  await page.clock.resume()
  reconnect = await loseConnection(page)
  await name(page, 'Written in the tunnel')
  await expect(page.getByText('Unsaved edits')).toBeVisible()
  await page.close()
  await reconnect()
  const later = await anotherTab(page, '#/drive/routine')
  await expect(later.getByRole('heading', { name: 'Written in the tunnel' })).toBeVisible()
  await expectSynced(later)
  expect((await ana.saved('routine')).title).toBe('Written in the tunnel')
})

test('a newer version in Drive is replaced only after a yes', async ({ page }) => {
  const { ana, breakdown } = await openRoutine(page)
  const conflict = page.getByText('Both versions are safe: yours in this browser, the other in Drive.')
  async function editBothSides(mine: string, theirs: string) {
    const reconnect = await loseConnection(page)
    await name(page, mine)
    await expect(page.getByText('Unsaved edits')).toBeVisible()
    await ana.save('routine', { ...breakdown, title: theirs })
    await reconnect()
    await expect(conflict).toBeVisible()
  }

  await editBothSides('Mine', 'From the phone')
  await page.getByRole('button', { name: 'Replace Drive copy' }).click()
  await answer(page, 'Cancel')
  await expect(conflict).toBeVisible()
  expect((await ana.saved('routine')).title).toBe('From the phone')
  await page.getByRole('button', { name: 'Replace Drive copy' }).click()
  await answer(page, 'Replace Drive copy')
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Mine')

  await editBothSides('Not worth keeping', 'From the phone again')
  await page.getByRole('button', { name: 'Discard draft' }).click()
  await answer(page, 'Discard draft')
  await expect(title(page)).toHaveValue('From the phone again')
  expect((await ana.saved('routine')).title).toBe('From the phone again')
})

test('creating in a shared folder asks first', async ({ page }) => {
  const ana = person('ana')
  const partner = ana.drive.seedFolder(ana.breakdowns.id, 'With partner', true)
  const lessons = ana.drive.seedFolder(ana.breakdowns.id, 'Lessons', true)
  partner.shared = true
  const files = () => ana.drive.files.filter(file => file.name.endsWith('.breakdown'))
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)

  await page.getByRole('button', { name: 'With partner', exact: true }).click()
  await create(page).click()
  await expect(page.getByRole('dialog')).toContainText('People with access to “With partner” will be able to see this Breakdown.')
  await answer(page, 'Cancel')
  await create(page).click()
  await answer(page, 'Create')
  await expect(title(page)).toBeFocused()
  await name(page, 'For both of us')
  await expectSynced(page)
  expect(files()).toMatchObject([{ name: 'For both of us.breakdown', parents: [partner.id] }])
  // A duplicate goes into the same folder, so it asks too.
  for (const reply of ['Cancel', 'Create']) {
    await choose(page, 'More', 'Duplicate Breakdown')
    await expect(page.getByRole('dialog')).toContainText('People with access to “With partner” will be able to see this Breakdown.')
    expect(files()).toHaveLength(1)
    await answer(page, reply)
  }
  await expect(title(page)).toHaveValue('For both of us (copy)')
  await expect.poll(() => files().map(file => file.parents)).toEqual([[partner.id], [partner.id]])

  // A folder that is shared while the title is typed.
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.getByRole('navigation', { name: 'Drive folders' }).getByRole('button', { name: 'Breakdowns' }).click()
  await page.getByRole('button', { name: 'Lessons', exact: true }).click()
  await create(page).click()
  await expect(title(page)).toBeFocused()
  lessons.shared = true
  await name(page, 'Private')
  await answer(page, 'Cancel')
  await expect(page.getByText('Not saved to Drive, because others can see the folder.')).toBeVisible()
  expect(files()).toHaveLength(2)
})

test('losing the right to edit keeps the unsaved edits, and losing access hides the Breakdown', async ({ page }) => {
  const { ana, breakdown } = await openRoutine(page)
  const { capabilities } = ana.file('routine')
  capabilities!.canEdit = false
  await name(page, 'Unsaved')
  await expect(page.getByText('View only')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Unsaved', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Replace Drive copy' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Discard draft' }).click()
  await answer(page, 'Cancel')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Unsaved', exact: true })).toBeVisible()
  capabilities!.canEdit = true
  await page.getByRole('button', { name: 'Retry access' }).click()
  await expectSynced(page)
  expect(await ana.saved('routine')).toMatchObject({ title: 'Unsaved', patterns: breakdown.patterns.map(({ title }) => ({ title })) })

  ana.file('routine').trashed = true
  await expect(page.getByRole('heading', { name: 'Unsaved', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Open Drive Breakdown' })).toBeVisible()
  await expect(page.getByText('Unsaved', { exact: true })).toHaveCount(0)
})
