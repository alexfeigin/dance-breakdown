import { makeBreakdown, makeSegment } from '../src/lib/seed'
import type { Page, Route } from '@playwright/test'
import { answerSignIn, connect, expectSynced, hold, interrupt, refuseSaves, person, useDrive, type Person } from './fakeGoogle'
import {
  anotherTab, breakIndexedDB, choose, downloadFrom, dismissAll, expect, expectSegments, expectSaved, importFile, newFolder, openFolder, openMenu, openWith,
  place, practiceVideo, readDownload, seedStorage, test, tile, message,
} from './fixtures'

const lesson = (title: string, folder?: string[]) =>
  makeBreakdown({ title, folder, patterns: [makeSegment({ title: 'Whip', notes: 'Stay low', timestamp: 2.5 })] })

test('a backup restores everything after a reset', async ({ page }) => {
  const ana = person('ana')
  await ana.save('routine', lesson('Routine'))
  await useDrive(page, ana)
  await openWith(page, [lesson('Turn', ['Lessons'])])
  const local = place(page, 'On this browser')
  const reset = async (answer: string) => {
    await choose(page, 'Backup', 'Reset local data')
    await page.getByRole('dialog').getByRole('button', { name: answer }).click()
  }
  await reset('Cancel')
  await newFolder(local, 'Empty')
  await page.goto('#/library')
  await page.getByLabel('New move name').fill('My own drill')
  await page.getByLabel('New move name').press('Enter')
  await page.goto('')
  await openMenu(page, 'Backup')
  const backup = await readDownload(await downloadFrom(page, () =>
    page.getByRole('button', { name: 'Export everything (.json)' }).click()))

  // Edits that Drive doesn't have yet are not local data.
  await connect(page, ana)
  const allowSaves = await refuseSaves(page)
  await tile(page, 'Routine').getByRole('link').click()
  await page.getByLabel('Breakdown title').fill('Unsent')
  await page.getByLabel('Breakdown title').press('Enter')
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Leave' }).click()
  await allowSaves()

  await reset('Reset local data')
  await expect(page.getByText('No Local Breakdowns yet.')).toBeVisible()
  await expect(local.getByRole('button', { name: 'Lessons', exact: true })).toHaveCount(0)
  await connect(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Unsent')
  await expectSynced(page)
  await page.getByRole('link', { name: 'All Breakdowns' }).click()

  await newFolder(local, 'Made since')
  await importFile(page, 'backup.json', backup)
  for (const name of ['Empty', 'Made since']) await expect(local.getByRole('button', { name, exact: true })).toBeVisible()
  await openFolder(local, 'Lessons')
  await tile(page, 'Turn').getByRole('link').click()
  await expectSegments(page, ['Whip'])
  await expect(page.getByLabel('Segment notes')).toHaveValue('Stay low')
  await page.goto('#/library')
  await expect(page.getByRole('button', { name: 'Remove My own drill' })).toBeVisible()
})

test('a Breakdown moves to Drive with its folder and Video, and stays here if that fails', async ({ page }) => {
  const ana = person('ana')
  await useDrive(page, ana)
  await openWith(page, [lesson('Turn', ['Lessons']), lesson('Deleted meanwhile')])
  await connect(page, ana)
  const local = place(page, 'On this browser')
  const other = await anotherTab(page)
  await choose(tile(page, 'Deleted meanwhile'), 'Actions for Deleted meanwhile', 'Save to Google Drive')
  await expect(page.getByRole('dialog')).toBeVisible()
  await choose(tile(other, 'Deleted meanwhile'), 'Actions for Deleted meanwhile', 'Delete')
  await expect(tile(page, 'Deleted meanwhile')).toHaveCount(0)
  await page.getByRole('dialog').getByRole('button', { name: 'Save to Drive' }).click()
  await expect(message(page, '“Deleted meanwhile” was deleted, so it was not saved to Google Drive.')).toBeVisible()
  await dismissAll(page)

  await openFolder(local, 'Lessons')
  const saveToDrive = async (answer: string, before = () => {}) => {
    await choose(tile(page, 'Turn'), 'Actions for Turn', 'Save to Google Drive')
    const dialog = page.getByRole('dialog', { name: 'Save to Google Drive?' })
    await expect(dialog).toContainText('Save “Turn” to “Breakdowns / Lessons” in ana@example.test?')
    before()
    await dialog.getByRole('button', { name: answer }).click()
  }
  await saveToDrive('Cancel')
  await tile(page, 'Turn').getByRole('link').click()
  await page.getByRole('button', { name: 'Add Video' }).click()
  await page.getByLabel('Open a Video from this device').setInputFiles(practiceVideo)
  await expectSaved(page)
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  expect(ana.names()).toEqual([])

  const allowSaves = await refuseSaves(page)
  await saveToDrive('Save to Drive')
  await expect(message(page, 'Saving “Turn” to Google Drive isn’t finished. It is still on this browser. Drive doesn’t answer right now.')).toBeVisible()
  await expect(tile(page, 'Turn')).toBeVisible()
  await dismissAll(page)
  await allowSaves()
  let release = () => {}
  await saveToDrive('Save to Drive', () => { release = hold(ana) })
  await tile(page, 'Turn').getByLabel('Actions for Turn').click()
  await expect(tile(page, 'Turn').getByRole('button', { name: 'Delete' })).toBeDisabled()
  // It goes on while the user is on another page.
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  release()
  await expect(message(page, '“Turn” saved to Google Drive.')).toBeVisible()
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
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

/** A Local Breakdown with an open Video, and a click on **Save to Drive**. */
async function startSave(page: Page, title: string) {
  await tile(page, title).getByRole('link').click()
  await page.getByRole('button', { name: 'Add Video' }).click()
  await page.getByLabel('Open a Video from this device').setInputFiles(practiceVideo)
  await expectSaved(page)
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await choose(tile(page, title), 'Actions for ' + title, 'Save to Google Drive')
  await page.getByRole('dialog').getByRole('button', { name: 'Save to Drive' }).click()
}
/** This browser's database fails to read one of the app's stores, until the returned function is called. */
async function refuseReads(page: Page, store: 'work' | 'files') {
  await page.evaluate(store => {
    const tab = window as unknown as { refused: number; allowReads: () => void }
    const { get, getAll } = IDBObjectStore.prototype
    tab.refused = 0
    const refuse = <A extends unknown[], R>(read: (...args: A) => R) => function (this: IDBObjectStore, ...args: A) {
      if (this.name !== store) return read.apply(this, args)
      tab.refused++
      throw new DOMException('Broken by the test', 'UnknownError')
    }
    IDBObjectStore.prototype.get = refuse(get)
    IDBObjectStore.prototype.getAll = refuse(getAll)
    tab.allowReads = () => Object.assign(IDBObjectStore.prototype, { get, getAll })
  }, store)
  const allow = () => page.evaluate(() => (window as unknown as { allowReads: () => void }).allowReads())
  return Object.assign(allow, { count: () => page.evaluate(() => (window as unknown as { refused: number }).refused) })
}
const inDrive = (me: Person) => me.drive.files.filter(file => !file.mimeType.includes('folder')).map(file => file.name).sort()

test('a save to Drive that was interrupted loses nothing and makes nothing twice', async ({ page }) => {
  const ana = person('ana')
  await useDrive(page, ana)
  await openWith(page, [lesson('Turn')])
  await connect(page, ana)
  // This tab is there all the time, and takes over from the one that saves.
  const second = await anotherTab(page)
  await expect(second.getByLabel('Drive account')).toContainText('ana@example.test')
  await expect(tile(second, 'Turn')).toBeVisible()
  // The tab closes while the Video is on its way, and the next one before Drive's last answer.
  const videoSent = interrupt(ana, 'practice.webm', false)
  await startSave(page, 'Turn')
  await videoSent
  const documentSent = interrupt(ana, 'Turn.breakdown', true)
  await page.close()
  await documentSent
  expect(inDrive(ana)).toEqual(['Turn.breakdown', 'practice.webm'])
  const third = await anotherTab(second)
  await expect(place(third, 'On this browser').getByRole('heading', { name: 'Turn', exact: true })).toBeVisible()
  await second.close()

  await expect(message(third, '“Turn” saved to Google Drive.')).toBeVisible()
  await expect(third.getByText('No Local Breakdowns yet.')).toBeVisible()
  expect(inDrive(ana)).toEqual(['Turn.breakdown', 'practice.webm'])
  const file = (name: string) => ana.drive.files.find(file => file.name === name)!
  expect(await ana.saved(file('Turn.breakdown').id)).toMatchObject({ video: { kind: 'drive', id: file('practice.webm').id } })
  await tile(third, 'Turn').getByRole('link').click()
  await expectSegments(third, ['Whip'])
  await expect(third.locator('video')).toBeVisible()
})

test('only the same account goes on with an interrupted save, in one tab, and not after Cancel', async ({ page }) => {
  const [ana, ben] = [person('ana'), person('ben')]
  await useDrive(page, ana, ben)
  await openWith(page, [lesson('Turn'), lesson('Whip')])
  // Too short to be used after a reload.
  await connect(page, ana, 50)
  const cancelled = interrupt(ana, 'practice.webm', false)
  await startSave(page, 'Whip')
  await cancelled
  await page.getByRole('button', { name: 'Cancel upload' }).click()
  await expect(message(page, 'Saving “Whip” to Google Drive was stopped.')).toBeVisible()
  const sent = interrupt(ana, 'practice.webm', false)
  await startSave(page, 'Turn')
  await sent
  await page.reload()
  await expect(message(page, 'Saving “Turn” to Google Drive isn’t finished. It is still on this browser. It goes on when you reconnect.')).toBeVisible()
  // The one that was cancelled doesn't wait for anything.
  await expect(message(page, 'other task')).toHaveCount(0)
  // Another account connects just when this browser's storage stops answering.
  const allowReads = await refuseReads(page, 'work')
  await message(page, 'isn’t finished').getByRole('button', { name: 'Reconnect' }).click()
  await answerSignIn(page, { token: 'ben', expiresIn: 3600 })
  await expect(page.getByText('ben@example.test').first()).toBeVisible()
  await expect(message(page, 'the app can’t tell whether work with Google Drive is unfinished')).toBeVisible()
  await expect(message(page, 'isn’t finished')).toHaveCount(0)
  await allowReads()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(message(page, 'the app can’t tell')).toHaveCount(0)
  await expect(message(page, 'isn’t finished')).toHaveCount(0)
  await expect(tile(page, 'Turn')).toBeVisible()
  expect([ana.sent, ben.sent]).toEqual([['practice.webm', 'practice.webm'], []])

  const other = await anotherTab(page)
  await choose(page, 'Account', 'Switch account')
  await answerSignIn(page, { token: 'ana', expiresIn: 3600 })
  const saved = '“Turn” saved to Google Drive.'
  await expect.poll(async () => await message(page, saved).count() + await message(other, saved).count()).toBe(1)
  await expect(place(other, 'On this browser').getByRole('heading', { name: 'Turn', exact: true })).toHaveCount(0)
  await expect(tile(other, 'Whip')).toBeVisible()
  expect([ana.sent, ben.sent]).toEqual([['practice.webm', 'practice.webm', 'practice.webm', 'Turn.breakdown'], []])
})

test('a save that can’t go on says why and is tried again until it is done', async ({ page }) => {
  const ana = person('ana')
  await page.clock.install()
  await useDrive(page, ana)
  await openWith(page, [lesson('Turn')])
  await connect(page, ana)
  const other = await anotherTab(page)
  await expect(tile(other, 'Turn')).toBeVisible()
  // Drive can't be reached to send anything, from either tab.
  let tries = 0
  const uploads = 'https://www.googleapis.com/upload/drive/v3/**'
  const fail = (route: Route) => {
    tries++
    return route.abort('internetdisconnected')
  }
  await page.context().route(uploads, fail)
  await startSave(page, 'Turn')
  const waits = (reason: string) => expect(message(page, 'Saving “Turn” to Google Drive isn’t finished. It is still on this browser. ' + reason + ' The app keeps trying.')).toBeVisible()
  await waits('Drive doesn’t answer right now.')
  expect(tries).toBe(1)
  await page.clock.runFor(20_000)
  expect(tries).toBe(1)
  await page.clock.runFor(15_000)
  await expect.poll(() => tries).toBe(2)
  await other.close()

  // Drive is back, but this browser can't read the video file.
  await page.context().unroute(uploads, fail)
  const allowReads = await refuseReads(page, 'files')
  await expect.poll(async () => {
    await page.clock.runFor(5_000)
    return allowReads.count()
  }, { intervals: [50] }).toBeGreaterThan(0)
  await waits('This browser’s storage doesn’t answer right now.')
  const reads = await allowReads.count()
  await page.clock.runFor(20_000)
  expect(await allowReads.count()).toBe(reads)
  expect(ana.sent).toEqual([])
  await allowReads()
  await page.clock.runFor(15_000)
  await expect(message(page, '“Turn” saved to Google Drive.')).toBeVisible()
  expect(inDrive(ana)).toEqual(['Turn.breakdown', 'practice.webm'])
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
  await seedStorage(other, { plans: [lesson('Already here')], library: [{ id: 'a', name: 'My own drill' }] })
  await other.goto('')
  await importFile(other, 'pending-backup.json', backup)
  await tile(other, 'Latest edits').getByRole('link').click()
  await expectSegments(other, ['Whip'])
  // An import adds to what is there.
  await other.goto('#/library')
  await expect(other.getByRole('button', { name: 'Remove My own drill' })).toBeVisible()
  await other.goto('')
  await expect(tile(other, 'Already here')).toBeVisible()
})
