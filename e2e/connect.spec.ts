import type { Page } from '@playwright/test'
import { makeBreakdown } from '../src/lib/breakdown/seed'
import { answerSignIn, connect, expectSynced, hold, loseConnection, person, reader, refuseSaves, signInWindows, useDrive } from './fakeGoogle'
import { anotherTab, choose, driveKeyPrefix, expect, message, openMenu, openWith, place, test, tile } from './fixtures'

const reconnect = (page: Page) => page.getByRole('button', { name: 'Reconnect', exact: true })
const hour = '01:00:01'

/** Someone whose Drive has one Breakdown with a Video. Its ID is the same for everyone, as if both had it. */
async function dancer(name: string, title: string) {
  const me = person(name)
  await me.saveVideo('clip')
  await me.save('routine', makeBreakdown({ title, video: { kind: 'drive', id: 'clip' } }))
  return me
}

async function rename(page: Page, title: string) {
  await page.getByLabel('Breakdown title').fill(title)
  await page.getByLabel('Breakdown title').press('Enter')
}

test('a connection lasts through reloads until it expires, then one click brings it back', async ({ page }) => {
  const ana = await dancer('ana', 'Routine')
  const ben = await dancer('ben', 'Practice')
  await page.clock.install()
  await useDrive(page, ana, ben)
  await page.goto('')
  await connect(page, ana)
  await expect(tile(page, 'Routine')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Create in Google Drive' })).toBeEnabled()
  await expect(tile(page, 'Routine')).toHaveCount(1)

  await page.clock.fastForward(hour)
  await expect(reconnect(page)).toBeVisible()
  // What was on screen stays, also after a reload, and nothing looks like an error.
  for (const reload of [false, true]) {
    if (reload) await page.reload()
    await expect(page.getByText('ana@example.test')).toBeVisible()
    await expect(tile(page, 'Routine')).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
  }
  // A tile asks for the connection and then opens.
  await tile(page, 'Routine').getByRole('link').click()
  await answerSignIn(page, { token: 'ana', expiresIn: 3600 })
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Routine')
  await expectSynced(page)

  // If someone else signs in for it, they get their own library.
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.clock.fastForward(hour)
  await expect(reconnect(page)).toBeVisible()
  await tile(page, 'Routine').getByRole('link').click()
  await answerSignIn(page, { token: 'ben', expiresIn: 3600 })
  await expect(tile(page, 'Practice')).toBeVisible()
  await expect(tile(page, 'Routine')).toHaveCount(0)
})

test('unsaved edits outlive an expired connection and are saved once a click or Reconnect brings it back', async ({ page }) => {
  const ana = await dancer('ana', 'Routine')
  await page.clock.install()
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  const restore = await loseConnection(page)
  await rename(page, 'Edited')
  const only = page.getByText('Your changes are only on this device until Google Drive is connected again.')
  await expect(page.getByText('Only on this device', { exact: true })).toBeVisible()
  await page.clock.fastForward(hour)
  await expect(only).toBeVisible()
  await restore()
  // The page stays, and so does the work on it.
  await rename(page, 'Edited, then expired')
  expect(await signInWindows(page), 'typing opens no window').toBe(0)

  // An ordinary click brings the connection back. After a closed window the next one doesn't, and the button does.
  await page.getByLabel('Song').click()
  await answerSignIn(page, 'closed')
  await expect(page.getByText('Choose Reconnect to go on.')).toBeVisible()
  await page.getByLabel('Song').click()
  expect(await signInWindows(page)).toBe(0)
  await expect(only).toBeVisible()
  await connect(page, ana)
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Edited, then expired')
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Edited, then expired')

  await page.clock.fastForward(hour)
  await expect(reconnect(page)).toBeVisible()
  await rename(page, 'Edited again')
  await page.getByLabel('Song').click()
  await answerSignIn(page, { token: 'ana', expiresIn: 3600 })
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Edited again')

  // Edits whose page was left are saved too, once she is connected again.
  const allowSaves = await refuseSaves(page)
  await rename(page, 'Edited, then left')
  await expect(page.getByText('Only on this device', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await page.clock.fastForward(hour)
  await expect(reconnect(page)).toBeVisible()
  allowSaves()
  await connect(page, ana)
  await expect.poll(async () => (await ana.saved('routine')).title).toBe('Edited, then left')
})

test('another account sees nothing of the first one and never saves its edits', async ({ page }) => {
  const ana = await dancer('ana', 'Routine')
  const ben = await dancer('ben', 'Practice')
  for (const id of ['first', 'second']) await ana.save(id, makeBreakdown({ title: 'Ana’s ' + id }))
  await ana.save('sent', makeBreakdown({ title: 'Sent to Ana' }))
  Object.assign(ana.file('sent'), reader)
  await useDrive(page, ana, ben)
  await page.clock.install()
  await page.goto('')
  await connect(page, ana)
  await expect(tile(page, 'Sent to Ana')).toBeVisible()
  await tile(page, 'Routine').getByRole('link').click()
  await expect(page.locator('video')).toBeVisible()
  const allowSaves = await refuseSaves(page)
  const anas = /Routine|Private to Ana|Sent to Ana|Ana’s|ana@/
  await rename(page, 'Private to Ana')
  await expect(page.getByText('Only on this device', { exact: true })).toBeVisible()

  // A third tab has told her about two of her files, and she missed the first message.
  const library = await anotherTab(page)
  const refuseDeletion = async (id: string) => {
    const title = 'Ana’s ' + id
    await expect(tile(library, title)).toContainText('0 Segments')
    await ana.save(id, makeBreakdown({ title, description: 'From the phone' }))
    await choose(tile(library, title), 'Actions for ' + title + '.breakdown', 'Delete')
    await expect(message(library, title)).toBeVisible()
  }
  await refuseDeletion('first')
  await page.clock.fastForward(30_000)
  await openMenu(library, 'Missed messages: 1')
  await expect(library.getByRole('listitem').filter({ hasText: '“Ana’s first.breakdown” changed in Drive' })).toBeVisible()
  await refuseDeletion('second')

  // Something on her page is still going on when the account changes, and fails after that.
  await page.evaluate(() => {
    navigator.canShare = () => true
    navigator.share = () => new Promise((_, reject) => { Object.assign(window, { failShare: () => reject(new Error('Failed')) }) })
  })
  await choose(page, 'More', 'Printable handout')
  await page.getByRole('button', { name: 'Share…' }).click()
  await page.waitForFunction(() => 'failShare' in window)

  // Ben signs in from another tab while Ana's edits are open in this one.
  const other = await anotherTab(page)
  await other.getByLabel('Drive account').click()
  await other.getByRole('button', { name: 'Switch account' }).click()
  await answerSignIn(other, { token: 'ben', expiresIn: 3600 })
  await expect(tile(other, 'Practice')).toBeVisible()
  await expect(other.getByText(anas)).toHaveCount(0)
  await tile(other, 'Practice').getByRole('link').click()
  await expect(other.getByLabel('Breakdown title')).toHaveValue('Practice')
  await expectSynced(other)
  await expect(page.getByText(/Routine|Private to Ana/)).toHaveCount(0)
  await expect(page.locator('video')).toHaveCount(0)
  await page.evaluate(() => (window as unknown as { failShare(): void }).failShare())
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)))
  await expect(page.getByText(anas)).toHaveCount(0)
  await openMenu(page, 'Missed messages')
  await expect(page.getByText('Problems that left the screen')).toBeVisible()
  await expect(tile(library, 'Practice')).toBeVisible()
  await expect(library.getByText(anas)).toHaveCount(0)
  await openMenu(library, 'Missed messages')
  await expect(library.getByText('Problems that left the screen')).toBeVisible()
  await library.close()
  expect((await ben.saved('routine')).title).toBe('Practice')

  // After a reload, what this browser remembers shows before Drive answers. That is Ben's alone.
  await other.goto('')
  const release = hold(ben)
  await other.reload()
  await expect(tile(other, 'Practice')).toBeVisible()
  await expect(other.getByText(anas)).toHaveCount(0)
  await other.getByRole('button', { name: 'Recent on Drive' }).click()
  await expect(place(other, 'Google Drive').getByRole('link')).toHaveText(['Practice.breakdown'])
  release()

  await other.close()
  await allowSaves()
  await page.goto('')
  await choose(page, 'Drive account', 'Switch account')
  await answerSignIn(page, { token: 'ana', expiresIn: 3600 })
  await expect(page.getByText('ana@example.test')).toBeVisible()
  await expect(page.getByText('Practice')).toHaveCount(0)
  await page.goto('#/drive/routine')
  await page.getByRole('dialog').getByRole('button', { name: 'Recover' }).click()
  await expect(page.getByRole('heading', { name: 'Private to Ana' })).toBeVisible()
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Private to Ana')
  expect((await ben.saved('routine')).title).toBe('Practice')
  // Ben's stays out of what is remembered for Ana.
  await page.goto('')
  hold(ana)
  await page.reload()
  await expect(tile(page, 'Private to Ana')).toBeVisible()
  await expect(page.getByText(/Practice|ben@/)).toHaveCount(0)
})

test('Disconnect clears the account from every tab and keeps its unsaved edits', async ({ page }) => {
  const ana = await dancer('ana', 'Routine')
  await useDrive(page, ana)
  await openWith(page, [makeBreakdown({ title: 'On this browser' })])
  await connect(page, ana)
  const library = await anotherTab(page)
  const open = await anotherTab(page, '#/drive/routine')
  await expect(tile(library, 'Routine')).toBeVisible()
  await expect(open.locator('video')).toBeVisible()
  await open.getByRole('button', { name: 'Edit Breakdown' }).click()
  const allowSaves = await refuseSaves(open)
  await rename(open, 'Edited')
  await expect(open.getByText('Only on this device', { exact: true })).toBeVisible()

  await choose(page, 'Drive account', 'Disconnect')
  for (const tab of [page, library]) {
    await expect(tab.getByRole('button', { name: 'Google Drive', exact: true })).toBeEnabled()
    await expect(tab.getByRole('listitem').getByRole('heading')).toHaveText(['On this browser'])
    await expect(tab.getByText('ana@example.test')).toHaveCount(0)
  }
  await expect(open.getByText(/Routine|Edited/)).toHaveCount(0)
  await open.getByText('Reconnect the original account').click()
  expect(await signInWindows(open), 'nothing connects by itself after Disconnect').toBe(0)
  await expect(open.locator('video')).toHaveCount(0)
  // Of Ana's Drive only the unsaved edits are left in this browser.
  await expect.poll(() => page.evaluate(async prefix => {
    const folder = await navigator.storage.getDirectory().then(root => root.getDirectoryHandle('drive-videos', { create: true }))
    const videos: string[] = []
    for await (const name of (folder as unknown as { keys(): AsyncIterable<string> }).keys()) videos.push(name)
    const remembered = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const database = indexedDB.open('dance-breakdown-drive')
      database.onerror = () => reject(database.error)
      database.onsuccess = () => {
        const keys = database.result.transaction('views').objectStore('views').getAllKeys()
        keys.onsuccess = () => { database.result.close(); resolve(keys.result) }
      }
    })
    const drafts = Object.keys(localStorage).filter(key => key.startsWith(prefix + 'draft:'))
    return { videos, remembered, drafts: drafts.length, session: localStorage.getItem(prefix + 'session') }
  }, driveKeyPrefix)).toEqual({ videos: [], remembered: [], drafts: 1, session: null })

  await allowSaves()
  await connect(open, ana)
  await expect(open.getByLabel('Breakdown title')).toHaveValue('Edited')
  await expectSynced(open)
  expect((await ana.saved('routine')).title).toBe('Edited')
})

test('closing, refusing or cancelling the sign-in leaves everything as it was', async ({ page }) => {
  const ana = await dancer('ana', 'Routine')
  await useDrive(page, ana)
  await openWith(page, [makeBreakdown({ title: 'On this browser' })])
  const signIn = page.getByRole('button', { name: 'Google Drive', exact: true })
  await signIn.click()
  await answerSignIn(page, 'closed')
  await expect(page.getByText('Google sign-in closed or was blocked. Allow pop-ups and retry.')).toBeVisible()
  await signIn.click()
  await answerSignIn(page, 'denied')
  await expect(page.getByText('Drive access was denied. You can still work locally.')).toBeVisible()
  await signIn.click()
  await page.getByRole('button', { name: 'Cancel connection' }).click()
  await expect(signIn).toBeEnabled()
  await expect(tile(page, 'On this browser')).toBeVisible()

  await connect(page, ana)
  await choose(page, 'Drive account', 'Switch account')
  await answerSignIn(page, 'closed')
  await expect(page.getByText('Google sign-in closed or was blocked.')).toBeVisible()
  await page.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByText('ana@example.test')).toBeVisible()
  await expect(tile(page, 'Routine')).toBeVisible()
})
