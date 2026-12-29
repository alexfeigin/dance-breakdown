import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { exportBreakdown } from '../src/lib/breakdown/transfer'
import { driveDocument } from '../src/lib/migration/__tests__/oldFormats'
import { connect, expectSynced, loseConnection, person, refuseSaves, useDrive } from './fakeGoogle'
import { anotherTab, choose, expect, dismiss, expectSegments, keep, newFolder, openFolder, place, storedVersions, test, tile, message, version } from './fixtures'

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
  await expect(page.getByText('Only on this device', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await expect(page.getByText('Not in Drive yet')).toBeVisible()
  const closed = page
  await closed.close()
  await reconnect()

  page = await anotherTab(closed)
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

test('edits made offline are saved when the connection returns, or recovered or abandoned after closing the tab', async ({ page }) => {
  await page.clock.install()
  const { ana } = await openRoutine(page)
  let reconnect = await loseConnection(page)
  await name(page, 'Written on the train')
  await expect(message(page, 'The app keeps trying. Until it works, your changes are only on this device.')).toBeVisible()
  await expect(page.getByText('Only on this device', { exact: true })).toBeVisible()
  // With the clock stopped, only hearing about the connection can start the save.
  await page.clock.pauseAt(Date.now() + 60_000)
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeEnabled()
  await reconnect()
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Written on the train')
  await expectSynced(page)

  // Leaving and coming back during a save stops neither that one nor the next.
  await page.clock.resume()
  let arrive = () => {}
  ana.receive = async () => {
    ana.receive = undefined
    await new Promise<void>(resolve => { arrive = resolve })
    return false
  }
  await name(page, 'Written on the platform')
  await expect(page.getByText('Saving…')).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.goBack()
  await expect(title(page)).toHaveValue('Written on the platform')
  arrive()
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Written on the platform')
  await name(page, 'Written on the train')
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Written on the train')
  await expectSynced(page)
  await page.clock.pauseAt(Date.now() + 120_000)

  // The user can also ask for it.
  let allowSaves = await refuseSaves(page)
  await name(page, 'Written on the stairs')
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeEnabled()
  await allowSaves()
  expect((await ana.saved('routine')).title).toBe('Written on the train')
  await page.getByRole('button', { name: 'Retry save' }).click()
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Written on the stairs')

  // Without hearing anything, it tries again by itself, also after the page was left.
  await page.clock.resume()
  allowSaves = await refuseSaves(page)
  await name(page, 'Written in the hall')
  await expect(page.getByText('Only on this device', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await expect(page.getByText('Has changes that are only on this device.')).toBeVisible()
  await allowSaves()
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Written in the hall')
  await expect(page.getByText('Has changes that are only on this device.')).toHaveCount(0)
  await tile(page, 'Written in the hall').getByRole('link').click()
  await expectSynced(page)

  let tab = page
  async function closeWith(text: string) {
    reconnect = await loseConnection(tab)
    await name(tab, text)
    await expect(tab.getByText('Only on this device', { exact: true })).toBeVisible()
    await tab.close()
    await reconnect()
    tab = await anotherTab(tab, '#/drive/routine')
    await expect(tab.getByRole('dialog')).toContainText('You have some unsaved work on this device. Would you like to recover it or abandon it?')
    await expect(tab.getByRole('heading', { name: saved })).toBeVisible()
  }
  let saved = 'Written in the hall'
  await closeWith('Written in the tunnel')
  // Another tab doesn't get them without an answer either.
  const second = await anotherTab(tab, '#/drive/routine/edit')
  await expect(second.getByRole('dialog')).toContainText('Would you like to recover it or abandon it?')
  expect((await ana.saved('routine')).title).toBe(saved)
  await second.close()
  await tab.reload()
  await expect(tab.getByRole('dialog')).toBeVisible()
  // Closing the question changes nothing, and it can be answered later.
  await tab.keyboard.press('Escape')
  await expect(tab.getByRole('dialog')).toHaveCount(0)
  await expect(tab.getByText('Unsaved work on this device')).toBeVisible()
  await tab.getByRole('button', { name: 'Edit Breakdown' }).click()
  await answer(tab, 'Not now')
  await expect(tab.getByRole('heading', { name: saved })).toBeVisible()
  expect((await ana.saved('routine')).title).toBe(saved)
  await tab.getByRole('button', { name: 'Recover or abandon…' }).click()
  await answer(tab, 'Recover')
  await expect(tab.getByRole('heading', { name: 'Written in the tunnel' })).toBeVisible()
  await expectSynced(tab)
  expect((await ana.saved('routine')).title).toBe('Written in the tunnel')

  saved = 'Written in the tunnel'
  await tab.getByRole('button', { name: 'Edit Breakdown' }).click()
  await closeWith('Not worth keeping')
  await answer(tab, 'Abandon')
  await expectSynced(tab)
  await tab.reload()
  await expectSynced(tab)
  await expect(tab.getByRole('heading', { name: saved })).toBeVisible()
  expect((await ana.saved('routine')).title).toBe(saved)
})

test('a newer version in Drive is replaced only after a yes', async ({ page }) => {
  const { ana, breakdown } = await openRoutine(page)
  async function editBothSides(mine: string, theirs: string) {
    const reconnect = await loseConnection(page)
    await name(page, mine)
    await expect(page.getByText('Only on this device', { exact: true })).toBeVisible()
    await ana.save('routine', { ...breakdown, title: theirs, description: 'Written there' })
    await reconnect()
    await expect(version(page, 'Your version on this device')).toContainText(mine)
    await expect(version(page, 'The version in Google Drive')).toContainText(theirs)
    await expect(version(page, 'The version in Google Drive')).toContainText('Written there')
    // Nothing can be typed into either.
    await expect(title(page)).toHaveCount(0)
  }

  await editBothSides('Mine', 'From the phone')
  await keep(page, 'Your version on this device', 'Cancel')
  expect((await ana.saved('routine')).title).toBe('From the phone')
  await keep(page, 'Your version on this device')
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Mine')

  await editBothSides('Not worth keeping', 'From the phone again')
  await keep(page, 'The version in Google Drive')
  await expect(title(page)).toHaveValue('From the phone again')
  expect((await ana.saved('routine')).title).toBe('From the phone again')
  expect(ana.names()).toHaveLength(1)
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
  await page.getByRole('button', { name: 'Discard draft' }).click()
  await answer(page, 'Cancel')
  // The same tab goes on with its own work, without asking.
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Unsaved', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  capabilities!.canEdit = true
  await page.getByRole('button', { name: 'Retry access' }).click()
  await expectSynced(page)
  expect(await ana.saved('routine')).toMatchObject({ title: 'Unsaved', patterns: breakdown.patterns.map(({ title }) => ({ title })) })

  // Also if the page is left while the title is typed, once the app knows and once before.
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByLabel('Breakdown title').fill('Typed before')
  capabilities!.canEdit = false
  await expect(page.getByText('View only')).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await dismiss(page, 'You can’t change it in Google Drive any more. Your changes are kept on this device.')
  capabilities!.canEdit = true
  await tile(page, 'Unsaved').getByRole('link').click()
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Typed before')
  await page.getByLabel('Breakdown title').fill('Typed last')
  capabilities!.canEdit = false
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await expect(message(page, 'Your changes are kept on this device.')).toBeVisible()
  capabilities!.canEdit = true
  await message(page, 'Your changes are kept on this device.').getByRole('button', { name: 'Open' }).click()
  await expect(page.getByRole('heading', { name: 'Typed last', exact: true })).toBeVisible()
  await expectSynced(page)

  ana.file('routine').trashed = true
  await expect(page.getByRole('heading', { name: 'Typed last', exact: true })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Open Drive Breakdown' })).toBeVisible()
  await expect(page.getByText('Typed last', { exact: true })).toHaveCount(0)
})

test('a Breakdown saved by an older version is brought up to date once, when someone who may edit it opens it', async ({ page, anotherBrowser }) => {
  const ana = person('ana')
  // Its name was changed in Drive, and it is shared.
  const file = await ana.putDocument('routine', 'By hand.breakdown', driveDocument.text)
  file.shared = true
  ana.drive.grants.set('routine', [{ id: 'cleo', type: 'user', role: 'writer', emailAddress: 'cleo@example.test' }])
  await ana.saveVideo('clip')
  // Up to date, but not in the bytes that the app writes.
  await ana.putDocument('current', 'Current.breakdown', JSON.stringify(exportBreakdown(makeBreakdown({ title: 'Current' })), null, 2))
  const [before, current] = [structuredClone(file), await ana.bytes('current')]
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  // Looking at the library changes nothing.
  await expect(tile(page, 'Routine')).toContainText('Whip')
  await expect.poll(async () => (await storedVersions(page))['Drive document']).toEqual({ 'earlier version, notOpened': 1, 'version 2': 1 })
  expect(ana.sent).toEqual([])

  await choose(tile(page, 'Routine'), 'Actions for By hand.breakdown', 'View mode')
  await expect(page.locator('video')).toBeVisible()
  await expect(page.getByRole('article')).toContainText('Slow https://example.com/whip')
  const upgraded = driveDocument.text.replace('"schemaVersion":1', '"schemaVersion":2')
  expect(await ana.bytes('routine')).toBe(upgraded)
  expect(ana.file('routine')).toEqual({ ...before, sha256Checksum: expect.not.stringMatching(before.sha256Checksum!), size: before.size })
  expect(ana.drive.grants.get('routine')).toHaveLength(1)
  expect((await storedVersions(page))['Drive document']).toEqual({ 'version 2': 2 })

  // A remembered preview that isn't what its checksum says is never taken for the document.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const opening = indexedDB.open('dance-breakdown-drive')
    opening.onsuccess = () => {
      const transaction = opening.result.transaction('views', 'readwrite')
      const store = transaction.objectStore('views')
      const reading = store.get('ana/document-2/routine')
      reading.onsuccess = () => { reading.result.plan.patterns[0].title = 'Tampered'; store.put(reading.result, 'ana/document-2/routine') }
      transaction.oncomplete = () => { opening.result.close(); resolve() }
      transaction.onerror = () => reject(transaction.error)
    }
  }))
  await page.reload()
  await expect(page.locator('video')).toBeVisible()
  await expect(page.getByRole('article')).toContainText('Whip')

  // Nothing is sent for one that is up to date, there or in another browser.
  const phone = await anotherBrowser()
  await useDrive(phone, ana)
  for (const [id, title] of [['routine', 'Routine'], ['current', 'Current']]) {
    await phone.goto('#/drive/' + id + '/edit')
    if (id === 'routine') await connect(phone, ana)
    await expect(phone.getByLabel('Breakdown title')).toHaveValue(title)
  }
  await expectSynced(phone)
  expect(ana.sent).toEqual(['By hand.breakdown'])
  expect([await ana.bytes('routine'), await ana.bytes('current')]).toEqual([upgraded, current])
})
