import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { test as base, expect, type BrowserContext, type Download, type Locator, type Page } from '@playwright/test'
import type { Timings } from '../src/lib/timings'
import { asRecords } from '../src/lib/__tests__/records'
import type { Breakdown, Move } from '../src/lib/breakdown/types'
import { recordCoverage } from './coverage'
import { installFakeSignIn } from './fakeGoogle'

export { expect }

export const pendingKey = 'wcs-sequence-planner:pending'
export const driveKeyPrefix = 'wcs-sequence-planner:drive:'

/**
 * Each test gets a fresh browser with fake Google sign-in. Any request that
 * would leave the local server is blocked and fails the test.
 */
export const test = base.extend<{ timings: Partial<Timings>; escapes: string[]; anotherBrowser: () => Promise<Page> }>({
  /**
   * Next to nothing for every wait that always runs its full time. `silentTab` keeps its real time, because a tab that is
   * only busy would lose editing, and a test sits through it only if a tab really is silent. That test sets its own.
   */
  timings: [{ saveHere: 10, saveInDrive: 10, saveAgain: 50, checkDrive: 100, returnToListing: 300 }, { option: true }],
  // The e2e build has a placeholder client ID, so every page would otherwise load Google sign-in.
  escapes: [async ({ browser, context, page, timings }, use) => {
    const finishCoverage = await recordCoverage(browser, context, page)
    const escapes: string[] = []
    await stayLocal(context, escapes, timings)
    await use(escapes)
    await finishCoverage()
    expect(escapes, 'requests that would have left the machine').toEqual([])
  }, { auto: true }],
  /** A page in a browser that shares nothing with the first one, for a second person or device. */
  anotherBrowser: async ({ browser, contextOptions, escapes, timings }, use) => {
    const contexts: BrowserContext[] = []
    await use(async () => {
      const context = await browser.newContext(contextOptions)
      contexts.push(context)
      await stayLocal(context, escapes, timings)
      return context.newPage()
    })
    for (const context of contexts) await context.close()
  },
})

async function stayLocal(context: BrowserContext, escapes: string[], timings: Partial<Timings>) {
  await context.addInitScript(timings => { globalThis.testTimings = timings }, timings)
  await installFakeSignIn(context)
  await context.route(url => url.hostname !== '127.0.0.1', route => {
    escapes.push(route.request().url())
    return route.abort('blockedbyclient')
  })
}

/** The app in another tab of the same browser. */
export async function anotherTab(page: Page, address = '') {
  const tab = await page.context().newPage()
  await tab.goto(address)
  return tab
}

/** A six-second test Video that Chromium can play. */
export const practiceVideo = { name: 'practice.webm', mimeType: 'video/webm', buffer: readFileSync('e2e/practice.webm') }
/** The same recording with other bytes, because Drive's copy of a Video is reused when the bytes are the same. */
export const secondVideo = { ...practiceVideo, name: 'second.webm', buffer: Buffer.concat([practiceVideo.buffer, Buffer.alloc(1)]) }

/** Opens the app with these Breakdowns saved on this browser. */
export async function openWith(page: Page, breakdowns: Breakdown[], address = '') {
  await seedStorage(page, { breakdowns, library: [] })
  await page.goto(address)
}

export const expectSaved = (page: Page) => expect(page.getByText('Saved on this browser', { exact: true })).toBeVisible()

/** Which versions this browser has stored, as `scripts/stored-versions.js` counts them. */
export const storedVersions = async (page: Page) =>
  page.evaluate<Record<string, Record<string, number>>>(await readFile(new URL('../scripts/stored-versions.js', import.meta.url), 'utf8'))

/** What the app says about something that happened. Several can be on screen, so name the one you mean. */
export const message = (page: Page, text: string | RegExp) => page.getByLabel('Messages', { exact: true }).locator('.message').filter({ hasText: text })
/** Waits for a message and closes it, so that the next one like it can't be mistaken for this one. */
export async function dismiss(page: Page, text: string | RegExp) {
  await message(page, text).getByRole('button', { name: 'Dismiss' }).click()
  await expect(message(page, text)).toHaveCount(0)
}
/** Closes every message, because they can cover what the user wants to press next (#109). */
export async function dismissAll(page: Page) {
  const close = page.getByLabel('Messages', { exact: true }).getByRole('button', { name: 'Dismiss' })
  // One can leave by itself just before the click.
  while (await close.count()) await close.first().click({ timeout: 500 }).catch(() => {})
}
/** Undoes what a message says was done. */
export const undo = (page: Page, done: string) => message(page, done).last().getByRole('button', { name: 'Undo' }).click()

/** One of the two versions of a Breakdown that was changed in two places. */
export const version = (page: Page, label: string) => page.getByRole('group', { name: label, exact: true })
export async function keep(page: Page, label: string, answer = 'Keep this version') {
  await version(page, label).getByRole('button', { name: 'Keep this version' }).click()
  await page.getByRole('dialog').getByRole('button', { name: answer, exact: true }).click()
}

/** The names in the editor's sequence, top to bottom. */
export const expectSegments = (page: Page, names: string[]) => expect.poll(() =>
  page.getByRole('combobox', { name: /^Segment \d+ name$/ }).evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))).toEqual(names)

/** One Segment in the editor, by its name. The first one, if several have it. */
export async function segment(page: Page, name: string) {
  const cards = page.getByRole('article')
  let index = -1
  await expect.poll(async () => {
    const names = await cards.getByRole('combobox').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))
    return index = names.indexOf(name)
  }, `a Segment named “${name}”`).toBeGreaterThanOrEqual(0)
  return cards.nth(index)
}

/** The Breakdown's tile in the library. */
export const tile = (page: Page, title: string) => page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: title, exact: true }) })

/** Opens a menu of the page, a tile or a Segment, by the text on its button or the name of its icon. */
export function openMenu(owner: Page | Locator, name: string) {
  return owner.locator('summary').and(owner.getByText(name).or(owner.getByLabel(name))).click()
}
export async function choose(owner: Page | Locator, menu: string, action: string) {
  await openMenu(owner, menu)
  await owner.getByRole('button', { name: action }).click()
}

/**
 * Write storage as the app does, before the app loads.
 * A blank page on the app's origin holds the origin's storage while it is seeded.
 */
export async function seedStorage(page: Page, data: {
  breakdowns?: Breakdown[]
  library?: Move[]
  /** Other entries beside those, or instead of them. */
  kv?: Record<string, unknown>
  local?: Record<string, string>
  /** Unfinished work with Drive, by key. */
  work?: Record<string, unknown>
}) {
  await page.route('**/__seed', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>seed</title>' }))
  await page.goto('__seed')
  const { breakdowns, library, local, work } = data
  const kv = { ...breakdowns || library ? asRecords({ breakdowns, library }) : {}, ...data.kv }
  await page.evaluate(async ({ kv, local, work = {} }) => {
    for (const [key, value] of Object.entries(local ?? {})) localStorage.setItem(key, value)
    for (const [name, store, values] of [['wcs-sequence-planner', 'kv', kv], ['dance-breakdown-work', 'work', work]] as const) {
      const entries = Object.entries(values).filter(([, value]) => value !== undefined)
      if (!entries.length) continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name)
        request.onupgradeneeded = () => request.result.createObjectStore(store)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite')
        for (const [key, value] of entries) tx.objectStore(store).put(value, key)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
      })
      db.close()
    }
  }, { kv, local, work })
  await page.unroute('**/__seed')
}

/** Make every IndexedDB open fail, as when storage is blocked or broken. */
export async function breakIndexedDB(page: Page) {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('Blocked by the test', 'UnknownError') }
  })
}

export async function readDownload(download: Download) {
  return readFile((await download.path())!, 'utf8')
}

export async function downloadFrom(page: Page, action: () => Promise<unknown>) {
  const [download] = await Promise.all([page.waitForEvent('download'), action()])
  return download
}

export async function importFile(page: Page, name: string, contents: string) {
  await openMenu(page, 'Backup')
  await page.getByLabel('Import a Breakdown or backup (.json)…').setInputFiles({
    name, mimeType: 'application/json', buffer: Buffer.from(contents),
  })
  // The menu stays open after a file is chosen; on narrow screens it covers the list.
  await openMenu(page, 'Backup')
}

/** One of the two halves of the Breakdowns page. */
export const place = (page: Page, name: 'Google Drive' | 'On this browser') =>
  page.locator('section').filter({ has: page.getByRole('heading', { name, exact: true }) })

/** Opens a folder's tile, or goes back up to a folder in the trail above the tiles. */
export const openFolder = (owner: Locator, name: string) => owner.getByRole('button', { name, exact: true }).click()

/** Picks a tile up with the mouse and holds it over something. It can already be held. */
export async function dragOver(page: Page, over: Locator, held?: Locator) {
  if (held) {
    await held.hover()
    await page.mouse.down()
    // Far enough to pick it up, so that the bin is there.
    const { x, y, width, height } = (await held.boundingBox())!
    await page.mouse.move(x + width / 2 + 8, y + height / 2)
  }
  const box = (await over.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 })
}
/** Where a dragged tile can be dropped to delete it. It is on the page only during the drag. */
export const bin = (page: Page) => page.getByText('Delete', { exact: true }).filter({ visible: true })
/** What the way up is called in every folder. */
export const wayUp = (owner: Locator, name: string) => owner.getByRole('button', { name: 'Up to ' + name, exact: true })

export async function newFolder(owner: Locator, name: string) {
  await owner.getByRole('button', { name: 'New folder' }).click()
  await owner.getByLabel('Folder name').fill(name)
  await owner.getByLabel('Folder name').press('Enter')
}
