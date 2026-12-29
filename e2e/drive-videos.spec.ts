import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { connect, interrupt, person, refuseSaves, useDrive, type Person } from './fakeGoogle'
import { anotherTab, choose, dismiss, dismissAll, expect, message, openFolder, place, practiceVideo, secondVideo, test, tile, undo } from './fixtures'

const lesson = (title: string, video?: string) => makeBreakdown({
  title, video: video ? { kind: 'drive', id: video } : null,
  patterns: [makeSegment({ title: 'Whip', notes: 'Stay low', timestamp: 1 }), makeSegment({ title: 'Anchor', timestamp: 2 })],
})
const dialog = (page: Page, name: string) => page.getByRole('dialog', { name })
const player = (page: Page) => page.locator('video')

async function open(page: Page, ana: Person) {
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
}
const view = (page: Page, title: string) => choose(tile(page, title), 'Actions for ' + title + '.breakdown', 'View mode')
const home = (page: Page) => page.getByRole('link', { name: 'All Breakdowns' }).click()

/** Chooses a file for the open Breakdown. */
async function upload(page: Page, video: typeof practiceVideo) {
  await page.getByRole('button', { name: 'Add Video' }).click()
  await page.getByLabel('Upload Video').setInputFiles(video)
  await dialog(page, 'Save Video?').getByRole('button', { name: 'Save Video' }).click()
}

/** Counts how often the page asks Drive for a Video's bytes. */
function countDownloads(page: Page, id: string) {
  let count = 0
  page.on('request', request => { if (request.url().includes('/files/' + id + '?alt=media')) count++ })
  return () => count
}

test('a Drive Video is attached, detached and trashed only after a yes', async ({ page }) => {
  const ana = person('ana')
  const breakdown = lesson('Routine')
  await ana.save('routine', breakdown)
  await ana.saveVideo('class', ana.drive.seedFolder(ana.videos.id, 'Practice', true).id)
  await open(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  const attach = async () => {
    await page.getByRole('button', { name: 'Add Video' }).click()
    await openFolder(dialog(page, 'Add Video'), 'Practice')
    await dialog(page, 'Add Video').getByRole('button', { name: 'class.webm' }).click()
    await dialog(page, 'Save Video?').getByRole('button', { name: 'Save Video' }).click()
    await expect(player(page)).toBeVisible()
  }
  await attach()

  // Each screen has its address: Back returns to the one before, and a reload stays.
  const title = page.getByLabel('Breakdown title')
  await page.getByRole('button', { name: 'View', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Routine', exact: true })).toBeVisible()
  await page.goBack()
  await page.getByRole('button', { name: 'Cut times' }).click()
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Done' })).toBeVisible()
  await page.goBack()
  await expect(title).toHaveValue('Routine')
  await page.reload()
  await expect(title).toHaveValue('Routine')
  await expect(player(page)).toBeVisible()
  const detach = async (answer: string) => {
    await page.getByRole('button', { name: 'Change Video' }).click()
    await dialog(page, 'Change Video').getByRole('button', { name: 'Detach Video' }).click()
    await dialog(page, 'Detach Video?').getByRole('button', { name: answer }).click()
  }
  await detach('Cancel')
  // Drive gets the change and answers that it can't right now, which doesn't prove that nothing changed.
  const uploads = 'https://www.googleapis.com/upload/drive/v3/**'
  const session = 'https://www.googleapis.com/session/busy'
  await page.route(session, route => route.fulfill({ status: 503 }))
  await page.route(uploads, route => route.fulfill({ headers: { Location: session, 'Access-Control-Expose-Headers': 'Location' } }))
  await detach('Detach Video')
  await expect(message(page, 'The Video change is not confirmed. Check Drive before retrying.')).toBeVisible()
  await page.unroute(uploads)
  await detach('Detach Video')
  await dialog(page, 'Keep the previous Video?').getByRole('button', { name: 'Keep Video' }).click()
  await expect(player(page)).toHaveCount(0)
  expect(ana.file('class').trashed).toBeFalsy()
  expect(await ana.saved('routine')).toMatchObject({ video: null, patterns: breakdown.patterns })

  // Detached again, it goes to the trash only after a yes.
  await attach()
  await page.getByRole('button', { name: 'Change Video' }).click()
  await dialog(page, 'Change Video').getByRole('button', { name: 'Detach Video' }).click()
  await dialog(page, 'Detach Video?').getByRole('button', { name: 'Detach Video' }).click()
  await expect(dialog(page, 'Keep the previous Video?')).toContainText('“class.webm”')
  expect(ana.file('class').trashed).toBeFalsy()
  await dialog(page, 'Keep the previous Video?').getByRole('button', { name: 'Move to trash' }).click()
  await expect.poll(() => ana.file('class').trashed).toBe(true)
})

test('an uploaded Video replaces the old one and starts a Breakdown of its own', async ({ page }) => {
  const ana = person('ana')
  const breakdown = lesson('Routine', 'class')
  await ana.saveVideo('class')
  await ana.save('routine', breakdown)
  await open(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  await page.getByRole('button', { name: 'Change Video' }).click()
  await page.getByLabel('Upload Video').setInputFiles(secondVideo)
  await dialog(page, 'Save Video?').getByRole('button', { name: 'Save Video' }).click()
  await expect(dialog(page, 'Keep the previous Video?')).toContainText('“class.webm”')
  ana.drive.writable = false
  await dialog(page, 'Keep the previous Video?').getByRole('button', { name: 'Move to trash' }).click()
  await expect(page.getByText(/Video change saved. Could not confirm moving the Video/)).toBeVisible()
  ana.drive.writable = true
  const second = ana.drive.files.find(file => file.name === 'second.webm')!
  expect(second.parents).toEqual([ana.videos.id])
  expect(await ana.saved('routine')).toMatchObject({ video: { id: second.id }, patterns: breakdown.patterns })

  await home(page)
  await place(page, 'Google Drive').getByRole('button', { name: 'Videos', exact: true }).click()
  await page.getByRole('button', { name: 'Create Breakdown with second.webm' }).click()
  await expect(player(page)).toBeVisible()
  await page.getByLabel('Breakdown title').fill('Sunday class')
  await page.getByLabel('Breakdown title').press('Enter')
  await expect.poll(ana.names).toContain('Sunday class.breakdown')
  const created = ana.drive.files.find(file => file.name === 'Sunday class.breakdown')!
  expect((await ana.saved(created.id)).video).toMatchObject({ kind: 'drive', id: second.id })
})

test('an interrupted Video upload goes on with the file chosen last, or asks for it', async ({ page }) => {
  const ana = person('ana')
  for (const title of ['Routine', 'Other', 'Late', 'Third']) await ana.save(title, lesson(title))
  await open(page, ana)
  const start = async (tab: Page, title: string, video: typeof practiceVideo) => {
    await tile(tab, title).getByRole('link').click()
    await upload(tab, video)
  }
  // Each has its own bytes, because a recording that is in Drive already isn't sent again.
  const recording = (name: string, extra: number) => ({ ...practiceVideo, name, buffer: Buffer.concat([practiceVideo.buffer, Buffer.alloc(extra)]) })
  const [routine, first, last, late, third, thirdLast] = ['routine.webm', 'first.webm', 'last.webm', 'late.webm', 'third.webm', 'third.webm'].map(recording)
  const attached = async (title: string) => {
    const { video } = await ana.saved(title)
    return video?.kind === 'drive' ? ana.drive.contents.get(video.id)?.size : video
  }
  // The user goes to another page while it is under way.
  let arrive = () => {}
  const sent = new Promise<void>(resolve => {
    ana.receive = async () => {
      ana.receive = undefined
      resolve()
      await new Promise<void>(go => { arrive = go })
      return false
    }
  })
  await start(page, 'Routine', routine)
  await sent
  await home(page)
  arrive()
  await expect(message(page, 'Video change saved.')).toBeVisible()
  expect(await attached('Routine')).toBe(routine.buffer.length)

  // Another tab is about to go on with an upload, and stands still right before it gets the lock.
  const other = await anotherTab(page)
  await expect(tile(other, 'Other')).toBeVisible()
  const allowSaves = await refuseSaves(page)
  await start(page, 'Other', first)
  for (const tab of [page, other]) await expect(message(tab, 'Uploading “first.webm” for “Other” isn’t finished.')).toBeVisible()
  await other.evaluate(() => {
    const tab = window as unknown as { paused: boolean; go: () => void }
    const request = navigator.locks.request.bind(navigator.locks) as (...args: unknown[]) => Promise<unknown>
    const go = new Promise<void>(resolve => { tab.go = resolve })
    navigator.locks.request = (async (name: string, ...rest: unknown[]) => {
      if (name.includes('work:') && (rest[0] as LockOptions).ifAvailable) {
        tab.paused = true
        await go
      }
      return request(name, ...rest)
    }) as typeof navigator.locks.request
    window.dispatchEvent(new Event('online'))
  })
  await other.waitForFunction(() => (window as unknown as { paused: boolean }).paused)
  // Then the user chooses another file in the first tab, and closes it.
  await upload(page, last)
  await expect(message(page, 'Uploading “last.webm” for “Other” isn’t finished.')).toBeVisible()
  await allowSaves()
  await page.close()
  await other.evaluate(() => (window as unknown as { go: () => void }).go())
  await expect(message(other, 'Video change saved.')).toBeVisible()
  expect(await attached('Other')).toBe(last.buffer.length)

  // The app goes on with another one, and Drive's answer doesn't come. No message says that nothing changed, because it did.
  const allowLate = await refuseSaves(other)
  await start(other, 'Late', late)
  await expect(message(other, 'Uploading “late.webm” for “Late” isn’t finished. The Breakdown may not use it yet.')).toBeVisible()
  await home(other)
  const arrived = new Promise<void>(resolve => {
    // A save that keeps the file's name doesn't send one.
    ana.receive = async (name, arrive) => {
      if (name) return false
      ana.receive = undefined
      await arrive()
      resolve()
      return true
    }
  })
  await allowLate()
  await other.evaluate(() => { window.dispatchEvent(new Event('online')) })
  await arrived
  expect(await attached('Late')).toBe(late.buffer.length)
  await message(other, 'Saving Video selection…').getByRole('button', { name: 'Cancel upload' }).click()
  await expect(message(other, 'The upload of “late.webm” was stopped. The Breakdown may use it already, so check that before you choose it again.')).toBeVisible()

  // The browser has no room for the file chosen last, which has the name of the one before.
  const allowAgain = await refuseSaves(other)
  await start(other, 'Third', third)
  await expect(message(other, 'Uploading “third.webm” for “Third” isn’t finished.')).toBeVisible()
  await allowAgain()
  await other.evaluate(() => { navigator.storage.estimate = async () => ({ quota: 1, usage: 1 }) })
  const lost = interrupt(ana, 'third.webm', false)
  await upload(other, thirdLast)
  await lost
  await other.reload()
  await expect(message(other, 'It isn’t confirmed that “third.webm” was added. The page closed meanwhile, and this browser could not keep the file. If the Breakdown doesn’t use it, choose the file again.')).toBeVisible()
  expect(await attached('Third')).toBeNull()
  expect(ana.sent).toEqual(['routine.webm', 'Routine.breakdown', 'last.webm', 'Other.breakdown', 'late.webm', 'Late.breakdown', 'third.webm'])
})

test('a Video is downloaded once, plays again after a reload and stops when access ends', async ({ page }) => {
  const ana = person('ana')
  await ana.saveVideo('class')
  await ana.save('first', lesson('First', 'class'))
  await ana.save('second', lesson('Second', 'class'))
  const downloads = countDownloads(page, 'class')
  await open(page, ana)
  await view(page, 'First')
  await expect(player(page)).toBeVisible()
  await page.reload()
  await expect(player(page)).toBeVisible()
  await home(page)
  await view(page, 'Second')
  await expect(player(page)).toBeVisible()
  expect(downloads()).toBe(1)

  ana.file('class').capabilities!.canDownload = false
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(page.getByText(/Video download denied/)).toBeVisible()
  await expect(player(page)).toHaveCount(0)
  await expect(page.getByText('Stay low')).toBeVisible()
  ana.file('class').capabilities!.canDownload = true
  await page.getByRole('button', { name: 'Retry Video' }).click()
  await expect(player(page)).toBeVisible()
  expect(downloads()).toBe(1)

  await home(page)
  await choose(page, 'Drive account', 'Clear Video cache')
  await expect(page.getByText('Video cache cleared')).toBeVisible()
  await view(page, 'First')
  await expect(player(page)).toBeVisible()
  expect(downloads()).toBe(2)
})

test('a Video that is missing, too large or interrupted leaves the notes usable', async ({ page }) => {
  const ana = person('ana')
  for (const id of ['large', 'class']) await ana.saveVideo(id)
  ana.file('large').size = '250000001'
  await ana.save('one', lesson('Gone', 'gone'))
  await ana.save('two', lesson('Large', 'large'))
  await ana.save('three', lesson('Interrupted', 'class'))
  const largeDownloads = countDownloads(page, 'large')
  let tries = 0
  await page.route('**/files/class?alt=media', route => ++tries === 1 ? route.abort() : route.fallback())
  await open(page, ana)
  await view(page, 'Gone')
  await expect(page.getByRole('button', { name: 'Authorize Video' })).toBeVisible()
  await expect(page.getByText('Stay low')).toBeVisible()
  await home(page)

  await view(page, 'Large')
  await expect(page.getByText(/250 MB/)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open Video in Drive' })).toHaveAttribute('href', /large/)
  await expect(page.getByText('Stay low')).toBeVisible()
  expect(largeDownloads()).toBe(0)
  await home(page)

  await view(page, 'Interrupted')
  await expect(page.getByText('Stay low')).toBeVisible()
  await page.evaluate(() => {
    const full = { write() { throw new DOMException('Full', 'QuotaExceededError') } }
    Object.defineProperty(FileSystemFileHandle.prototype, 'createWritable', { value: async () => new WritableStream(full) })
  })
  await page.getByRole('button', { name: 'Retry Video' }).click()
  await expect(page.getByText(/Browser storage full/)).toBeVisible()
  await page.getByRole('button', { name: 'Retry without caching' }).click()
  await expect(player(page)).toBeVisible()

  // A file that is too large is refused before anything is sent.
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await page.getByRole('button', { name: 'Change Video' }).click()
  await page.evaluate(() => Object.defineProperty(File.prototype, 'size', { get: () => 250_000_001 }))
  await page.getByLabel('Upload Video').setInputFiles({ ...practiceVideo, name: 'long.webm' })
  await dialog(page, 'Save Video?').getByRole('button', { name: 'Save Video' }).click()
  await expect(page.getByText(/Choose a smaller Video/)).toBeVisible()
  expect(ana.drive.files.some(file => file.name === 'long.webm')).toBe(false)
})

test.describe('while autosave waits', () => {
  // Far longer than the test, so an edit reaches Drive only if Delete saves it.
  test.use({ timings: { saveHere: 10, saveInDrive: 60_000, checkDrive: 100, returnToListing: 300 } })
  test('what is deleted in Drive comes back from the trash', async ({ page }) => {
    const ana = person('ana')
    await ana.saveVideo('class')
    const course = ana.drive.seedFolder(ana.breakdowns.id, 'Course', true)
    await ana.save('routine', lesson('Routine', 'class'))
    await ana.save('turn', lesson('Turn', 'class'), course.id)
    // Drive's listings are late for most of the time that the app allows for, so that the steps below meet an old one.
    ana.drive.lag = 200
    await open(page, ana)
    const drive = place(page, 'Google Drive')
    const trash = page.getByRole('region', { name: 'Google Drive' })
    const said = (text: string) => expect(page.getByRole('status').getByText(text)).toBeAttached()

    // The Video goes although it is used. The Breakdowns stay as they are, without it.
    await drive.getByRole('button', { name: 'Videos', exact: true }).click()
    await choose(drive, 'Actions for class.webm', 'Delete')
    await said('“class.webm” moved to trash. 2 Breakdowns use it.')
    await drive.getByRole('button', { name: 'Breakdowns', exact: true }).click()
    await view(page, 'Routine')
    await expect(page.getByText('Stay low')).toBeVisible()
    await expect(player(page)).toHaveCount(0)
    await home(page)

    // A Breakdown from its page, and a folder with everything in it. Neither takes the Video along.
    // Unsaved edits hold it back until Drive has them, so they are there again after Undo.
    await tile(page, 'Routine').getByRole('link').click()
    const allowSaves = await refuseSaves(page)
    const first = page.getByRole('combobox', { name: 'Segment 1 name' })
    await first.fill('Whip, refused')
    await choose(page, 'More', 'Delete Breakdown')
    await dismiss(page, 'It was not deleted, because Google Drive doesn’t have your latest edits yet.')
    expect(ana.file('routine').trashed).toBeFalsy()
    await allowSaves()
    await first.fill('Whip, just typed')
    await choose(page, 'More', 'Delete Breakdown')
    await said('“Routine” moved to trash.')
    await expect(tile(page, 'Routine')).toHaveCount(0)
    await undo(page, '“Routine” moved to trash.')
    await expect(tile(page, 'Routine')).toContainText('Whip')
    expect((await ana.saved('routine')).patterns[0].title).toBe('Whip, just typed')
    await choose(tile(page, 'Routine'), 'Actions for Routine.breakdown', 'Delete')
    await expect(tile(page, 'Routine')).toHaveCount(0)
    await choose(drive, 'Actions for Course', 'Delete')
    await said('“Course” and everything in it moved to trash.')
    await expect(drive.getByRole('button', { name: 'Course', exact: true })).toHaveCount(0)
    // Another tab of the library doesn't bring it back, and Undo brings back what is in it.
    await drive.getByRole('button', { name: 'Videos', exact: true }).click()
    await drive.getByRole('button', { name: 'Breakdowns', exact: true }).click()
    await expect(drive.getByRole('button', { name: 'Refresh' })).toBeEnabled()
    await expect(drive.getByRole('button', { name: 'Course', exact: true })).toHaveCount(0)
    await undo(page, '“Course” and everything in it moved to trash.')
    await openFolder(drive, 'Course')
    await expect(tile(page, 'Turn')).toContainText('Whip')
    await openFolder(drive.getByRole('navigation', { name: 'Drive folders' }), 'Breakdowns')
    await choose(drive, 'Actions for Course', 'Delete')
    await expect(drive.getByRole('button', { name: 'Course', exact: true })).toHaveCount(0)

    // Undo also works in the Trash itself.
    await page.getByRole('link', { name: 'Trash' }).click()
    await expect(trash.getByRole('button', { name: 'Restore Course' })).toBeVisible()
    await undo(page, '“Course” and everything in it moved to trash.')
    await expect(trash.getByRole('button', { name: 'Restore Course' })).toHaveCount(0)
    await home(page)
    await choose(drive, 'Actions for Course', 'Delete')
    await expect(drive.getByRole('button', { name: 'Course', exact: true })).toHaveCount(0)

    await page.reload()
    await page.getByRole('link', { name: 'Trash' }).click()
    await expect(trash.getByRole('listitem')).toHaveCount(3)
    await expect(trash.getByRole('listitem').getByText(/^Deleted /)).toHaveCount(3)
    await expect(trash.getByRole('button', { name: /^Restore/ })).toHaveText([/Restore/, /Restore/, /Restore/])
    // The folder with the other Breakdown is still in the trash, so what was in it can't be seen here.
    await expect(trash.getByText('Turn')).toHaveCount(0)
    for (const name of ['Routine', 'class.webm', 'Course']) {
      await trash.getByRole('button', { name: 'Restore ' + name }).click()
      await expect(trash.getByRole('button', { name: 'Restore ' + name })).toHaveCount(0)
    }
    await expect(trash.getByText('Nothing in the trash.')).toBeVisible()
    await home(page)
    await openFolder(drive, 'Course')
    await view(page, 'Turn')
    await expect(player(page)).toBeVisible()
    await home(page)

    // Its folder is gone, so it comes back at the top level. A no keeps what is in the trash.
    await choose(tile(page, 'Turn'), 'Actions for Turn.breakdown', 'Delete')
    await expect(tile(page, 'Turn')).toHaveCount(0)
    await openFolder(drive.getByRole('navigation', { name: 'Drive folders' }), 'Breakdowns')
    await choose(drive, 'Actions for Course', 'Delete')
    await expect(drive.getByRole('button', { name: 'Course', exact: true })).toHaveCount(0)
    await page.getByRole('link', { name: 'Trash' }).click()
    await dismissAll(page)
    await trash.getByRole('button', { name: 'Restore Turn' }).click()
    await expect(trash.getByRole('button', { name: 'Restore Turn' })).toHaveCount(0)
    expect(ana.names()).toContain('Turn.breakdown')
    for (const answer of ['Cancel', 'Delete forever']) {
      expect(ana.file(course.id).trashed).toBe(true)
      await trash.getByRole('button', { name: 'Delete Course forever' }).click()
      await dialog(page, 'Delete forever?').getByRole('button', { name: answer }).click()
    }
    await expect(trash.getByText('Nothing in the trash.')).toBeVisible()
    expect(ana.file(course.id)).toBeUndefined()
  })
})
