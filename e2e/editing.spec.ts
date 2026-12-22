import { readFile } from 'node:fs/promises'
import type { BrowserContext, Page } from '@playwright/test'
import { expect, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, installFakeSignIn } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { readDocument } from '../src/lib/driveDocuments'
import { exportBreakdown } from '../src/lib/transfer'

const signal = new AbortController().signal

/** Two tabs of one browser on the same Drive Breakdown. */
async function setup(first: Page, context: BrowserContext) {
  const owner = account('owner', 'owner@example.test')
  const { drive } = owner
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const folder = drive.seedFolder(root.id, 'Breakdowns', true)
  const videos = drive.seedFolder(root.id, 'Videos', true)
  await drive.upload({
    id: 'clip', create: { parent: videos.id, name: 'clip.webm' },
    data: new Blob([await readFile('e2e/practice.webm')], { type: 'video/webm' }),
  }, signal)
  for (const id of ['lesson', 'other']) {
    const plan = makeBreakdown({ title: id, video: { kind: 'drive', id: 'clip' }, patterns: [makePattern({ title: 'Turn', notes: 'Start' })] })
    await drive.upload({
      id, create: { parent: folder.id, name: id + '.breakdown' },
      data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }),
    }, signal)
  }
  async function open(page: Page, id = 'lesson') {
    const puts: string[] = []
    page.on('request', request => {
      if (request.method() === 'PUT') puts.push(readDocument(request.postData()!).title)
    })
    await fakeDriveApi(page, { owner })
    await page.goto('/#/drive/' + id)
    // The connection is remembered, so only the first tab signs in.
    if (page === first) {
      await page.getByText('Open from Google Drive').click()
      await answerSignIn(page, { token: 'owner', expiresIn: 3600 })
    }
    await expect(page.locator('.drive-bar')).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 }).or(page.getByRole('button', { name: 'Edit breakdown' })).first()).toBeVisible()
    return Object.assign(page, {
      puts,
      edit: page.getByRole('button', { name: 'Edit breakdown' }),
      heading: page.getByLabel('Breakdown title'),
      moved: page.getByText('Editing moved to another tab.'),
    })
  }
  const a = await open(first)
  async function another(id?: string) {
    const page = await context.newPage()
    await installFakeSignIn(page)
    return open(page, id)
  }
  return { a, another, title: async () => readDocument(await drive.contents.get('lesson')!.text()).title, drive }
}
const storedDrafts = (page: Page) => page.evaluate(() => Object.keys(localStorage).filter(item => item.includes('drive:draft:')))
const offline = (page: Page) => page.route('https://www.googleapis.com/**', route => route.abort('internetdisconnected'))

test('editing moves to the tab that asks and back, with the last edits', async ({ page, context }) => {
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toHaveValue('lesson')
  const b = await another()
  await b.edit.click()
  await expect(b.heading).toHaveValue('lesson')
  await expect(a.moved).toBeVisible()
  await expect(a.heading).toHaveCount(0)

  // The save for this is still waiting when the other tab asks.
  await b.heading.fill('Typed in B')
  await a.getByRole('button', { name: 'Edit here' }).click()
  await expect(a.heading).toHaveValue('Typed in B')
  await expect(a.moved).toHaveCount(0)
  await expect(b.moved).toBeVisible()
  await expect(b.getByRole('heading', { name: 'Typed in B' })).toBeVisible()
  expect(await title()).toBe('Typed in B')
  expect([a.puts, b.puts]).toEqual([[], ['Typed in B']])
  await a.heading.fill('And in A')
  await expect(b.getByRole('heading', { name: 'And in A' })).toBeVisible()
})

test('edits that could not be saved move along and are saved once', async ({ page, context }) => {
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  const b = await another()
  await offline(a)
  await a.heading.fill('Offline title')
  await expect(a.getByText(/Save unconfirmed/)).toBeVisible()
  // Viewing the other tab changes nothing.
  await expect(b.getByRole('heading', { name: 'lesson' })).toBeVisible()
  expect(b.puts).toEqual([])
  await b.edit.click()
  await expect(b.heading).toHaveValue('Offline title')
  await expect(b.getByText('Synced')).toBeVisible()
  await expect(a.moved).toBeVisible()
  await expect(a.getByText('Unsaved edits')).toHaveCount(0)
  expect(b.puts).toEqual(['Offline title'])
  expect(await title()).toBe('Offline title')
})

test('edits that exist only in one tab are not taken from it', async ({ page, context }) => {
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  await a.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') } })
  await offline(a)
  await a.heading.fill('Only here')
  await expect(a.getByText('Draft storage failed. Keep this tab open and retry saving.')).toBeVisible()
  const b = await another()
  await b.edit.click()
  await expect(b.getByText('Another tab has edits that could not be stored. Save or discard them there, then try again.')).toBeVisible()
  await expect(b.heading).toHaveCount(0)
  await expect(a.heading).toHaveValue('Only here')
  await expect(a.getByText(/Another tab wants to edit this Breakdown/)).toBeVisible()
  await a.unroute('https://www.googleapis.com/**')
  await a.locator('.drive-bar').getByRole('button', { name: 'Retry save' }).click()
  await expect(a.getByText('Synced')).toBeVisible()
  expect(await title()).toBe('Only here')
  await b.edit.click()
  await expect(b.heading).toHaveValue('Only here')
})

test('a tab that does not answer loses editing, and notices before it writes anything', async ({ page, context }) => {
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  const b = await another()
  await offline(a)
  await a.heading.fill('Before freezing')
  await expect(a.getByText(/Save unconfirmed/)).toBeVisible()
  await a.unroute('https://www.googleapis.com/**')
  a.puts.length = 0
  // Busy, so it neither answers nor hears that it lost the lock. Then it saves right away.
  const frozen = a.evaluate(() => {
    const until = Date.now() + 5000
    while (Date.now() < until);
    document.querySelector<HTMLButtonElement>('.drive-bar button.primary')?.click()
  })
  await b.edit.click()
  await expect(b.heading).toHaveValue('Before freezing')
  await b.heading.fill('Successor')
  await expect(b.getByText('Synced')).toBeVisible()
  await frozen
  await expect(a.moved).toBeVisible()
  await expect(a.getByRole('heading', { name: 'Successor' })).toBeVisible()
  expect(a.puts).toEqual([])
  expect(await title()).toBe('Successor')
  // Its edits went to the other tab, so nothing is left to come up as a conflict later.
  expect(await storedDrafts(a)).toEqual([])
})

test('a damaged draft is explained and kept, and does not leave Edit silently dead', async ({ page, context }) => {
  const { a, another } = await setup(page, context)
  await a.evaluate(() => localStorage.setItem('wcs-sequence-planner:drive:draft:["owner","lesson"]', '{"damaged'))
  const b = await another()
  const why = b.getByText('Cannot read the browser draft. Check browser storage and reopen to edit.')
  await expect(why).toBeVisible()
  await b.edit.click()
  await expect(b.getByText('Starting to edit…')).toHaveCount(0)
  await expect(why).toBeVisible()
  await expect(b.heading).toHaveCount(0)
  expect(await b.evaluate(() => localStorage.getItem('wcs-sequence-planner:drive:draft:["owner","lesson"]'))).toBe('{"damaged')
})

test('bytes of a save that was still preparing are never sent after editing moved', async ({ page, context }) => {
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  const b = await another()
  let answer = () => {}
  await a.route('https://www.googleapis.com/upload/**', async route => {
    await new Promise<void>(resolve => { answer = resolve })
    await route.fallback().catch(() => {})
  })
  await a.heading.fill('From A')
  await expect(a.getByText('Saving…')).toBeVisible()
  await b.edit.click()
  // A tries to finish first, for a limited time.
  await expect(b.heading).toHaveValue('From A', { timeout: 10_000 })
  await expect(a.moved).toBeVisible()
  await b.heading.fill('From B')
  await expect(b.getByText('Synced')).toBeVisible()
  answer()
  await expect(a.getByRole('heading', { name: 'From B' })).toBeVisible()
  expect(a.puts).toEqual([])
  expect(await title()).toBe('From B')
})

test('a save whose answer is late is recognized by the next tab, not repeated', async ({ page, context }) => {
  const { a, another, title, drive } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  const b = await another()
  let answer = () => {}
  await a.route('https://www.googleapis.com/session/**', async route => {
    const response = new Promise<void>(resolve => { answer = resolve })
    await drive.upload({ id: 'lesson', data: new Blob([new Uint8Array(route.request().postDataBuffer()!)], { type: 'application/json' }) }, signal)
    await response
    await route.abort().catch(() => {})
  })
  await a.heading.fill('Accepted')
  await expect.poll(title).toBe('Accepted')
  await b.edit.click()
  await expect(b.heading).toHaveValue('Accepted', { timeout: 10_000 })
  await expect(b.getByText('Synced')).toBeVisible()
  answer()
  expect([a.puts, b.puts]).toEqual([['Accepted'], []])
})

test('closing the editing tab frees editing, and tabs opened together save its draft once', async ({ page, context }) => {
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  await offline(a)
  await a.heading.fill('Left behind')
  await expect(a.getByText(/Save unconfirmed/)).toBeVisible()
  await a.close()
  const [b, c] = await Promise.all([another(), another()])
  await expect(b.getByRole('heading', { name: 'Left behind' })).toBeVisible()
  await expect(c.getByRole('heading', { name: 'Left behind' })).toBeVisible()
  expect([...b.puts, ...c.puts]).toEqual(['Left behind'])
  expect(await title()).toBe('Left behind')
  await b.edit.click()
  await expect(b.heading).toBeVisible()
  await expect(c.moved).toHaveCount(0)
})

test('editing another Breakdown in a second tab moves nothing', async ({ page, context }) => {
  const { a, another } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  const other = await another('other')
  await other.edit.click()
  await expect(other.heading).toHaveValue('other')
  await expect(a.heading).toBeVisible()
  await expect(a.moved).toHaveCount(0)
})

test('Cut mode moves to the other tab and leaves this one in View', async ({ page, context }) => {
  const { a, another } = await setup(page, context)
  await a.edit.click()
  await a.getByText('Cut times').click()
  await expect(a.heading).toHaveCount(0)
  const b = await another()
  await b.edit.click()
  await expect(b.heading).toBeVisible()
  await expect(a.moved).toBeVisible()
  await expect(a.edit).toBeVisible()
})

test('without Web Locks every tab can edit, as before', async ({ page, context }) => {
  await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'locks', { value: undefined }))
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  const b = await another()
  await b.edit.click()
  await expect(b.heading).toBeVisible()
  await expect(a.heading).toBeVisible()
  await b.heading.fill('From B')
  await expect.poll(title).toBe('From B')
  await expect(a.heading).toHaveValue('From B')
})

test('drafts left by several tabs come up one after the other, and none replaces Drive unasked', async ({ page, context }) => {
  const { a, another, title } = await setup(page, context)
  await a.edit.click()
  await expect(a.heading).toBeVisible()
  await offline(a)
  await a.heading.fill('Continues Drive')
  await expect(a.getByText(/Save unconfirmed/)).toBeVisible()
  await a.evaluate(() => {
    const key = Object.keys(localStorage).find(item => item.includes('drive:draft:'))!
    const other = JSON.parse(localStorage.getItem(key)!)
    other.plans[0].title = 'Older edit'
    localStorage.setItem(key + '-woken', JSON.stringify({ ...other, baseHash: 'an earlier revision', sentHash: undefined }))
  })
  await a.close()
  const b = await another()
  await expect.poll(title).toBe('Continues Drive')
  await expect(b.getByRole('heading', { name: 'Older edit' })).toBeVisible()
  await expect(b.getByText(/Both versions are safe/)).toBeVisible()
  await b.getByRole('button', { name: 'Keep both' }).click()
  await expect(b.getByRole('link', { name: 'Open “Older edit (conflicting copy)”' })).toBeVisible()
  await expect(b.getByRole('heading', { name: 'Continues Drive' })).toBeVisible()
  expect(await title()).toBe('Continues Drive')
  expect(await storedDrafts(b)).toEqual([])
})
