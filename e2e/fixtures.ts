import { readFile } from 'node:fs/promises'
import { test as base, expect, type Download, type Locator, type Page } from '@playwright/test'
import { recordCoverage } from './coverage'
import { installFakeSignIn } from './fakeGoogle'

export { expect }

export const pendingKey = 'wcs-sequence-planner:pending'
export const driveKeyPrefix = 'wcs-sequence-planner:drive:'

/**
 * Each test gets a fresh context with fake Google sign-in. Any request that
 * would leave the local server is blocked and fails the test.
 */
export const test = base.extend<{ escapes: string[] }>({
  // The e2e build has a placeholder client ID, so every page would otherwise load Google sign-in.
  escapes: [async ({ browser, context, page, baseURL }, use) => {
    const finishCoverage = await recordCoverage(browser, context, page)
    await installFakeSignIn(page)
    const escapes: string[] = []
    const local = new URL(baseURL!).host
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.host === local) return route.continue()
      escapes.push(url.href)
      return route.abort('blockedbyclient')
    })
    await use(escapes)
    await finishCoverage()
    expect(escapes, 'requests that would have left the machine').toEqual([])
  }, { auto: true }],
})

export interface LegacySegment {
  id: string
  title: string
  notes: string
  leaders: string
  followers: string
  timestamp: number | null
}
export interface LegacyBreakdown {
  id: string
  title: string
  description: string
  createdAt: number
  updatedAt: number
  video: { kind: 'local'; fileName: string } | { kind: 'youtube'; url: string } | null
  patterns: LegacySegment[]
}

/**
 * Write storage in the shape the app has always used, before the app loads.
 * A blank page on the app's origin holds the origin's storage while it is seeded.
 */
export async function seedStorage(page: Page, data: {
  plans?: unknown
  library?: unknown
  local?: Record<string, string>
}) {
  await page.route('**/__seed', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>seed</title>' }))
  await page.goto('__seed')
  await page.evaluate(async ({ plans, library, local }) => {
    for (const [key, value] of Object.entries(local ?? {})) localStorage.setItem(key, value)
    if (plans === undefined && library === undefined) return
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('wcs-sequence-planner')
      request.onupgradeneeded = () => request.result.createObjectStore('kv')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite')
      if (plans !== undefined) tx.objectStore('kv').put(plans, 'plans')
      if (library !== undefined) tx.objectStore('kv').put(library, 'library')
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  }, data)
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

export function openMenu(page: Page, label: string) {
  return page.locator('summary', { hasText: label }).click()
}

/** Opens a tile's Breakdown in View mode, from its menu. Pressing the tile itself opens the editor. */
export async function viewFrom(link: Locator) {
  const card = link.locator('xpath=ancestor::li[1]')
  await card.locator('summary').click()
  await card.getByRole('button', { name: 'View mode' }).click()
}

export async function importFile(page: Page, name: string, contents: string) {
  await openMenu(page, 'Backup')
  await page.getByLabel('Import a Breakdown or backup (.json)…').setInputFiles({
    name, mimeType: 'application/json', buffer: Buffer.from(contents),
  })
  // The menu stays open after a file is chosen; on narrow screens it covers the list.
  await openMenu(page, 'Backup')
}

export function storedItem(page: Page, key: string) {
  return page.evaluate(key => localStorage.getItem(key), key)
}
