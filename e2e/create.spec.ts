import type { Page } from '@playwright/test'
import { expect, seedStorage, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold, holdSaves } from './fakeGoogle'
import { readDocument } from '../src/lib/driveDocuments'
import { makeBreakdown } from '../src/lib/seed'

const email = 'a.rather.long.address.for.a.dance.teacher@example.test'
const create = (page: Page) => page.getByRole('button', { name: 'Create in Google Drive', exact: true })
const createLocal = (page: Page) => page.getByRole('button', { name: 'Create on this browser', exact: true })
const title = (page: Page) => page.getByLabel('Breakdown title')
const dialog = (page: Page) => page.getByRole('dialog')
const folder = (page: Page, name: string) => page.locator('.drive .folders').getByRole('button', { name, exact: true })
const tiles = (page: Page) => page.locator('.drive .card-link h2')
const home = (page: Page) => page.getByRole('link', { name: 'Breakdowns', exact: true }).click()

async function signIn(page: Page, expiresIn = 3600) {
  await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
  await answerSignIn(page, { token: 'me', expiresIn })
  await expect(create(page)).toBeEnabled()
}
/** An account with an empty private folder and a shared one. */
async function connect(page: Page) {
  const me = account('me', email)
  const { drive } = me
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  drive.seedFolder(root.id, 'Videos', true)
  const lessons = drive.seedFolder(docs.id, 'Lessons', true)
  const partner = drive.seedFolder(docs.id, 'With partner', true)
  partner.shared = true
  await fakeDriveApi(page, { me })
  await page.goto('')
  await signIn(page)
  return { me, drive, docs, lessons, partner,
    created: () => drive.files.filter(file => file.name.endsWith('.breakdown') && !file.trashed) }
}
/** The new Breakdown is in the editor and typing replaces its title. */
async function expectNew(page: Page) {
  await expect(title(page)).toHaveValue('New breakdown')
  await expect(title(page)).toBeFocused()
  await expect(page).toHaveURL(/#\/drive\/[\w-]+$/)
}

test('create in Breakdowns, name it, and find its tile after returning and reloading', async ({ page }) => {
  const { drive, docs, created } = await connect(page)
  await expect(page.getByRole('button', { name: 'Create locally' })).toHaveCount(0)
  await create(page).dblclick()
  await expectNew(page)
  await page.keyboard.type('Sugar push')
  await expect(page.getByText('Synced')).toBeVisible()
  await expect.poll(async () => readDocument(await drive.contents.get(created()[0].id)!.text()).title).toBe('Sugar push')
  expect(created()).toHaveLength(1)
  expect(created()[0]).toMatchObject({ parents: [docs.id], shared: false })

  // Only the click asked for the editor.
  await page.reload()
  await expect(page.locator('main.watch')).toBeVisible()
  await home(page)
  await expect(tiles(page)).toHaveText(['Sugar push'])
  // Nothing was put on this browser.
  await expect(page.locator('.local .card-link')).toHaveCount(0)
})

test('an empty private subfolder offers Create and puts it there without a notice', async ({ page }) => {
  const { lessons, created } = await connect(page)
  await folder(page, 'Lessons').click()
  await expect(page.getByText('No files in your Drive folder “Lessons” yet. Choose Create to start a Breakdown here.')).toBeVisible()
  await create(page).click()
  await expectNew(page)
  await expect(dialog(page)).toHaveCount(0)
  expect(created().map(file => file.parents)).toEqual([[lessons.id]])
  await home(page)
  await expect(page.getByRole('navigation', { name: 'Drive folders' })).toContainText('Lessons')
  await expect(tiles(page)).toHaveText(['New breakdown'])
})

test('a shared folder shows who will see it, with Cancel and Create', async ({ page }) => {
  const { partner, created } = await connect(page)
  await folder(page, 'With partner').click()
  await create(page).click()
  await expect(dialog(page)).toContainText('People with access to “With partner” will be able to see this Breakdown.')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(create(page)).toBeEnabled()
  expect(created()).toHaveLength(0)
  await create(page).click()
  await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
  await expectNew(page)
  expect(created().map(file => file.parents)).toEqual([[partner.id]])
})

test('a folder shared after it was shown gets the notice before anything is created', async ({ page }) => {
  const { lessons, created } = await connect(page)
  await folder(page, 'Lessons').click()
  await expect(create(page)).toBeEnabled()
  lessons.shared = true
  await create(page).click()
  await expect(dialog(page)).toContainText('“Lessons”')
  expect(created()).toHaveLength(0)
  // Leaving the page is a no.
  await page.goto('#/library')
  await expect(dialog(page)).toHaveCount(0)
  expect(created()).toHaveLength(0)
})

test('after a lost response, Create goes on with the same Breakdown', async ({ page }) => {
  const { me, created } = await connect(page)
  const release = holdSaves(me)
  // Drive takes it, and the connection drops before the answer.
  await page.evaluate(() => {
    const { send } = XMLHttpRequest.prototype
    XMLHttpRequest.prototype.send = function (body) {
      XMLHttpRequest.prototype.send = send
      ;(window as never as { __upload: XMLHttpRequest }).__upload = this
      send.call(this, body)
    }
  })
  await create(page).click()
  await expect.poll(() => me.savesWaiting).toBe(1)
  await page.evaluate(() => (window as never as { __upload: XMLHttpRequest }).__upload.dispatchEvent(new ProgressEvent('error')))
  await expect(page.getByRole('alert')).toHaveText('Could not confirm the new Breakdown. Choose Create again to go on with the same one.')
  release()
  const [first] = created()
  await create(page).click()
  await expectNew(page)
  expect(created()).toEqual([first])
  await expect(page).toHaveURL(new RegExp(first.id + '$'))
})

test('a request that never arrived is repeated', async ({ page }) => {
  const { created } = await connect(page)
  await page.route('https://www.googleapis.com/upload/drive/v3/**', route => route.abort(), { times: 1 })
  await create(page).click()
  await expect(page.getByRole('alert')).toContainText('Could not confirm the new Breakdown')
  expect(created()).toHaveLength(0)
  await create(page).click()
  await expectNew(page)
  expect(created()).toHaveLength(1)
})

test('leaving before Drive answers keeps the user where they went, and the tile appears', async ({ page }) => {
  const { me, created } = await connect(page)
  const release = holdSaves(me)
  await create(page).click()
  await expect.poll(() => me.savesWaiting).toBe(1)
  await expect(create(page)).toBeDisabled()
  await page.getByRole('link', { name: 'Library', exact: true }).click()
  release()
  await home(page)
  await expect(tiles(page)).toHaveText(['New breakdown'])
  await expect(page).toHaveURL(/#\/$/)
  expect(created()).toHaveLength(1)
  // That one is finished. Create makes another.
  await create(page).click()
  await expectNew(page)
  expect(created()).toHaveLength(2)
})

const library = (page: Page) => page.getByRole('link', { name: 'Library', exact: true }).click()

test('after leaving and coming back while a shared folder is checked, Create still shows the notice', async ({ page }) => {
  const { me, partner, created } = await connect(page)
  await folder(page, 'With partner').click()
  await expect(create(page)).toBeEnabled()
  const open = hold(me)
  await create(page).click()
  await library(page)
  await home(page)
  await create(page).click()
  open()
  await expect(dialog(page)).toContainText('“With partner”')
  expect(created()).toHaveLength(0)
  await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
  await expectNew(page)
  expect(created().map(file => file.parents)).toEqual([[partner.id]])
})

for (const left of [true, false]) {
  test('a folder shared during the upload is reported with the tile, ' + (left ? 'also after leaving' : 'without opening it'), async ({ page }) => {
    const { me, lessons, created } = await connect(page)
    await folder(page, 'Lessons').click()
    await expect(create(page)).toBeEnabled()
    const release = holdSaves(me)
    // The folder was checked by now.
    await page.route('https://www.googleapis.com/upload/drive/v3/**', route => {
      lessons.shared = true
      return route.fallback()
    }, { times: 1 })
    await create(page).click()
    await expect.poll(() => me.savesWaiting).toBe(1)
    if (left) await library(page)
    release()
    if (left) {
      await expect(page.getByRole('alert')).toHaveCount(0)
      await home(page)
    }
    await expect(page.getByRole('alert')).toContainText('“Lessons” is now shared, so other people may see the new Breakdown')
    await expect(tiles(page)).toHaveText(['New breakdown'])
    await expect(page).toHaveURL(/#\/$/)
    expect(created()).toHaveLength(1)
    // It was said once. Going on in the library ends it.
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await expect(tiles(page)).toHaveText(['New breakdown'])
  })
}

test('a lost answer after leaving is reported on return', async ({ page }) => {
  const { me, created } = await connect(page)
  const open = hold(me)
  await page.route('https://www.googleapis.com/upload/drive/v3/**', route => route.abort(), { times: 1 })
  await create(page).click()
  await library(page)
  const failed = page.waitForEvent('requestfailed', request => request.url().includes('/upload/'))
  open()
  await failed
  await home(page)
  await expect(page.getByRole('alert')).toContainText('Could not confirm the new Breakdown')
  await create(page).click()
  await expectNew(page)
  expect(created()).toHaveLength(1)
  await home(page)
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a sign-in that expires while creating says so, and Create goes on after Reconnect', async ({ page }) => {
  await page.clock.install()
  const { me, created } = await connect(page)
  const release = holdSaves(me)
  await create(page).click()
  await expect.poll(() => me.savesWaiting).toBe(1)
  await page.clock.fastForward(3_600_000)
  await expect(page.getByRole('alert')).toContainText('Reconnect and choose Create again')
  release()
  await expect(page).toHaveURL(/#\/$/)
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.getByRole('alert')).toHaveCount(0)
  const [first] = created()
  await create(page).click()
  await expectNew(page)
  expect(created()).toEqual([first])
})

test('Create shows only where a new Breakdown has a place, and fits beside both headings', async ({ page }) => {
  await page.clock.install()
  const { me } = await connect(page)
  const sections = [[page.locator('.drive h2').first(), create(page)], [page.locator('.local h2').first(), createLocal(page)]] as const
  for (const [heading, button] of sections) {
    const [text, box] = [(await heading.boundingBox())!, (await button.boundingBox())!]
    expect(box.x).toBeGreaterThanOrEqual(text.x + text.width)
    expect(Math.abs(box.y + box.height / 2 - text.y - text.height / 2)).toBeLessThan(6)
  }
  const width = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(await width()).toBeLessThanOrEqual(0)

  await page.getByRole('button', { name: 'Videos', exact: true }).click()
  await expect(create(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await create(page).click()
  await expectNew(page)
  await home(page)
  await page.getByRole('button', { name: 'Recent on Drive' }).click()
  await expect(create(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await page.getByLabel('Actions for New breakdown.breakdown').click()
  await page.getByRole('button', { name: 'Move to folder' }).click()
  await expect(create(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel' }).click()

  // Without a connection it can't be used, and the line still fits.
  const unusable = async () => {
    if (page.viewportSize()!.width > 500) await expect(create(page)).toBeDisabled()
    else await expect(create(page)).toBeHidden()
    expect(await width()).toBeLessThanOrEqual(0)
  }
  await page.clock.fastForward(3_600_000)
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeVisible()
  await unusable()
  const open = hold(me)
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeVisible()
  await unusable()
  open()
  await expect(create(page)).toBeEnabled()
})

test('a local Create names its folder, and hides when a search leaves the folder unclear', async ({ page }) => {
  const stored = ['Turn', 'Spin', 'Whip', 'Tuck'].map(name => makeBreakdown({ title: name, folder: ['Lessons'] }))
  await seedStorage(page, { plans: stored, library: [] })
  await page.goto('')
  await page.getByLabel('Search Breakdowns').fill('Turn')
  await expect(createLocal(page)).toBeVisible()
  await page.getByLabel('Search Breakdowns').fill('')
  await page.locator('.local .folders').getByRole('button', { name: 'Lessons', exact: true }).click()
  await page.getByLabel('Search Breakdowns').fill('Turn')
  await expect(createLocal(page)).toHaveCount(0)
  await page.getByLabel('Search Breakdowns').fill('')
  await createLocal(page).click()
  await expect(title(page)).toBeFocused()
  await home(page)
  await expect(page.locator('.local .card-link h2').first()).toHaveText('New breakdown')
})
