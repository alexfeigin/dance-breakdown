import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { expect, openMenu, seedStorage, storedItem, test, pendingKey } from './fixtures'
import { installFakeSignIn } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'

const status = (page: Page) => page.locator('header [role="status"]')
const cards = (page: Page) => page.locator('.breakdown-card h2')
const notes = (page: Page) => page.getByLabel('Pattern notes')

/** Another tab of the same browser. */
async function second(page: Page) {
  const tab = await page.context().newPage()
  await installFakeSignIn(tab)
  return tab
}

/** Write the whole list, as a tab running the version before separate records does on every edit. */
async function saveFromOldVersion(page: Page, plans: unknown[]) {
  await page.evaluate(async plans => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('wcs-sequence-planner')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite')
      tx.objectStore('kv').put(plans, 'plans')
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, plans)
}

test('two tabs keep each other’s new Breakdowns and follow each other’s edits', async ({ page }) => {
  await seedStorage(page, { plans: [], library: [] })
  await page.goto('')
  const other = await second(page)
  await other.goto('')
  for (const [tab, title] of [[page, 'First tab'], [other, 'Second tab']] as const) {
    await tab.getByRole('button', { name: 'Create on this browser' }).click()
    await tab.getByLabel('Breakdown title').fill(title)
    await expect(status(tab)).toHaveText('Saved on this browser')
    await tab.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  }
  for (const tab of [page, other]) {
    await expect(cards(tab)).toHaveText(['Second tab', 'First tab'])
    await tab.reload()
    await expect(cards(tab)).toHaveText(['Second tab', 'First tab'])
  }
  // Both editors show the same Breakdown. Following must not count as editing and bounce back.
  for (const tab of [page, other]) {
    await tab.locator('.card-link').first().click()
    await tab.getByRole('button', { name: 'Edit breakdown' }).click()
  }
  await other.getByLabel('Breakdown title').fill('Renamed')
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Renamed')
  await expect(status(page)).toHaveText('Saved on this browser')
  const revision = () => page.evaluate(() => new Promise<string>(resolve => {
    const request = indexedDB.open('wcs-sequence-planner')
    request.onsuccess = () => {
      const all = request.result.transaction('kv').objectStore('kv').getAll(IDBKeyRange.bound('breakdown:', 'breakdown;'))
      all.onsuccess = () => { request.result.close(); resolve(all.result.map(record => record.revision).join()) }
    }
  }))
  const before = await revision()
  await page.waitForTimeout(1500)
  expect(await revision()).toBe(before)
})

test('competing edits leave both versions, and the typing tab keeps its focus and its playing video', async ({ page }) => {
  const plan = makeBreakdown({
    title: 'Practice', video: { kind: 'local', fileName: 'practice.webm' }, patterns: [makePattern({ title: 'Turn', notes: 'Start.', timestamp: 0 })],
  })
  await seedStorage(page, { plans: [plan], library: [] })
  await page.goto('')
  await page.locator('.card-link').click()
  await page.getByRole('button', { name: 'Edit breakdown' }).click()
  await page.getByLabel('Re-open video').setInputFiles({ name: 'practice.webm', mimeType: 'video/webm', buffer: await readFile('e2e/practice.webm') })
  await expect(status(page)).toHaveText('Saved on this browser')
  const other = await second(page)
  await other.goto('#/breakdown/Practice')
  await expect(notes(other)).toBeVisible()
  const player = await page.locator('video').elementHandle()
  await player!.evaluate(video => { (video as HTMLVideoElement).muted = true; return (video as HTMLVideoElement).play() })

  // Both tabs type before either hears about the other's save.
  await page.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
  await other.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
  await notes(other).fill('Theirs')
  await expect(status(other)).toHaveText('Saved on this browser')
  await notes(page).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Mine')
  await expect(status(page)).toContainText('“Practice (conflicting copy)” has your edits')
  await page.keyboard.type(' too')

  await expect(page).toHaveURL(/#\/breakdown\/Practice_conflicting_copy$/)
  await expect(notes(page)).toHaveValue('Start. Mine too')
  await expect(notes(page)).toBeFocused()
  expect(await player!.evaluate(video => video.isConnected && !(video as HTMLVideoElement).paused)).toBe(true)

  await other.goto('#/')
  await other.reload()
  await expect(cards(other)).toHaveText(['Practice (conflicting copy)', 'Practice'])
  await other.goto('#/breakdown/Practice')
  await expect(notes(other)).toHaveValue('Theirs')
  await other.goto('#/plan/' + plan.id)
  await expect(notes(other)).toHaveValue('Theirs')
})

test('a tab still running the old version adds its edits without restoring a deleted Breakdown', async ({ page }) => {
  const [kept, deleted] = [makeBreakdown({ title: 'Kept' }), makeBreakdown({ title: 'Deleted' })]
  await seedStorage(page, { plans: [kept, deleted], library: [] })
  await page.goto('')
  await expect(cards(page)).toHaveCount(2)
  await page.locator('.breakdown-card', { hasText: 'Deleted' }).locator('summary').click()
  await page.getByRole('button', { name: /Delete/ }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(cards(page)).toHaveText(['Kept'])
  await expect(status(page)).toHaveText('Saved on this browser')

  await saveFromOldVersion(page, [{ ...kept, title: 'Kept, edited', updatedAt: Date.now() + 1 }, deleted])
  await page.reload()
  await expect(cards(page)).toHaveText(['Kept, edited'])
  await page.goto('#/plan/' + kept.id)
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Kept, edited')
})

test('an edit made right before the tab closes is there when the app opens again', async ({ page }) => {
  await seedStorage(page, { plans: [makeBreakdown({ title: 'Practice' })], library: [] })
  await page.goto('')
  await page.locator('.card-link').click()
  await page.getByRole('button', { name: 'Edit breakdown' }).click()
  // IndexedDB never answers this tab again, so only its Pending Save can carry the edit.
  await page.evaluate(() => { IDBObjectStore.prototype.getAll = () => new EventTarget() as never })
  await page.getByLabel('Breakdown title').fill('Last words')
  await page.waitForTimeout(50)
  await page.close({ runBeforeUnload: false })
  const reopened = await page.context().newPage()
  await installFakeSignIn(reopened)
  await reopened.goto('')
  await expect(cards(reopened)).toHaveText(['Last words'])
  expect(await reopened.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)), pendingKey)).toEqual([])
  expect(await storedItem(reopened, pendingKey)).toBeNull()
})

test('an open Cut session ends when another tab changes the Segments, even with other changes after it', async ({ page }) => {
  await seedStorage(page, {
    plans: [makeBreakdown({ title: 'Practice', patterns: [makePattern({ title: 'Turn' })] }), makeBreakdown({ title: 'Last' })], library: [],
  })
  await page.goto('#/breakdown/Practice/cut')
  const other = await second(page)
  // Autosave waits, so both changes are in the same save.
  await other.clock.install()
  await other.goto('#/breakdown/Practice')
  await expect(other.getByRole('combobox', { name: /^Pattern \d name$/ })).toHaveCount(1)
  await other.clock.pauseAt(Date.now() + 60_000)
  await openMenu(other, '+ Add pattern')
  await other.getByRole('button', { name: 'Blank pattern' }).click()
  await other.goto('#/breakdown/Last')
  await expect(other.getByLabel('Breakdown title')).toHaveValue('Last')
  await openMenu(other, '+ Add pattern')
  await other.getByRole('button', { name: 'Blank pattern' }).click()
  await expect(page).toHaveURL(/cut$/)
  await other.clock.runFor(1_000)
  await expect(page).toHaveURL(/#\/breakdown\/Practice$/)
  await expect(page.getByRole('combobox', { name: /^Pattern \d name$/ })).toHaveCount(2)
})
