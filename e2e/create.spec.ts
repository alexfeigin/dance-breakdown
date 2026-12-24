import type { Page, Route } from '@playwright/test'
import { expect, seedStorage, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold, holdSaves, installFakeSignIn } from './fakeGoogle'
import { readDocument } from '../src/lib/driveDocuments'
import type { FakeDrive } from '../src/lib/__tests__/fakeDrive'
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
/** Another tab of this browser may still be connected by itself. */
async function signInIfNeeded(page: Page, library = true) {
  const button = page.getByRole('button', { name: /^(Google Drive|Reconnect)$/ })
  await expect(button.or(library ? create(page) : title(page)).first()).toBeVisible()
  if (!await button.isVisible()) return
  await button.click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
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
/** The new Breakdown is in the editor and typing replaces its title. Drive has nothing yet. */
async function expectNew(page: Page) {
  await expect(title(page)).toHaveValue('New Breakdown')
  await expect(title(page)).toBeFocused()
  await expect(page).toHaveURL(/#\/drive\/[\w-]+\?new=1$/)
  await expect(page.getByText('Not in Drive yet')).toBeVisible()
}
const synced = (page: Page) => expect(page.getByText('Synced', { exact: true })).toBeVisible()
/** Everything sent to Drive that would create or change a file. Recording a view doesn't. */
function writes(page: Page) {
  const sent: string[] = []
  page.on('request', request => {
    if (request.url().includes('googleapis.com/') && request.method() !== 'GET' && !request.postData()?.includes('viewedByMeTime')) sent.push(request.method())
  })
  return sent
}
const uploads = 'https://www.googleapis.com/upload/drive/v3/**'

test('nothing is in Drive until the title is left, then one file with that name', async ({ page }) => {
  const { drive, docs, created } = await connect(page)
  await expect(page.getByRole('button', { name: 'Create locally' })).toHaveCount(0)
  const sent = writes(page)
  await create(page).dblclick()
  await expectNew(page)
  await page.keyboard.type('Sugar')
  // Longer than the pause that saves other edits, and than a poll.
  await page.waitForTimeout(3500)
  await page.keyboard.type(' push')
  // Another window in front takes the focus from the page, but the title isn't left.
  await title(page).evaluate(input => input.dispatchEvent(new FocusEvent('blur')))
  await page.waitForTimeout(1000)
  expect(sent).toEqual([])
  expect(created()).toEqual([])
  await page.keyboard.press('Enter')
  await synced(page)
  await expect(page).toHaveURL(/#\/drive\/[\w-]+$/)
  expect(created()).toHaveLength(1)
  expect(created()[0]).toMatchObject({ name: 'Sugar push.breakdown', parents: [docs.id], shared: false })
  expect(readDocument(await drive.contents.get(created()[0].id)!.text()).title).toBe('Sugar push')

  // The next title renames it, again only when the title is left.
  const before = sent.length
  await title(page).fill('Whip')
  await page.waitForTimeout(1500)
  expect(sent).toHaveLength(before)
  await page.getByLabel('Song', { exact: true }).click()
  await synced(page)
  expect(created().map(file => file.name)).toEqual(['Whip.breakdown'])

  // Only the click asked for the editor.
  await page.reload()
  await expect(page.locator('main.watch')).toBeVisible()
  await home(page)
  await expect(tiles(page)).toHaveText(['Whip'])
  await expect(page.getByLabel('Actions for Whip.breakdown')).toBeVisible()
  // Nothing was put on this browser.
  await expect(page.locator('.local .card-link')).toHaveCount(0)
})

test('leaving without input creates nothing and leaves nothing behind', async ({ page }) => {
  const { created } = await connect(page)
  const sent = writes(page)
  await create(page).click()
  await expectNew(page)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(1000)
  await home(page)
  await expect(create(page)).toBeEnabled()
  await expect(page.locator('.unfinished')).toHaveCount(0)
  // A reload has nothing to go back to.
  await create(page).click()
  await expectNew(page)
  await page.reload()
  await expect(create(page)).toBeEnabled()
  await expect(page).toHaveURL(/#\/$/)
  expect(sent).toEqual([])
  expect(created()).toEqual([])
})

test('typing a title and going straight to the library saves it without a question', async ({ page }) => {
  const { me, created } = await connect(page)
  await create(page).click()
  await expectNew(page)
  await page.keyboard.type('Sugar push')
  const release = holdSaves(me)
  await page.getByText('All Breakdowns').click()
  await expect.poll(() => me.savesWaiting).toBe(1)
  release()
  await expect(tiles(page)).toHaveText(['Sugar push'])
  await expect(page).toHaveURL(/#\/$/)
  await expect(dialog(page)).toHaveCount(0)
  expect(created().map(file => file.name)).toEqual(['Sugar push.breakdown'])
  // The same for the next title. The menu has the new name without Refresh.
  await tiles(page).click()
  await page.getByRole('button', { name: 'Edit Breakdown' }).click()
  await title(page).fill('Whip')
  await page.getByText('All Breakdowns').click()
  await expect(tiles(page)).toHaveText(['Whip'])
  await expect(dialog(page)).toHaveCount(0)
  await expect(page.getByLabel('Actions for Whip.breakdown')).toBeVisible()
})

test('typing goes on in the next field while the file is created', async ({ page }) => {
  const { me, drive, created } = await connect(page)
  const release = holdSaves(me)
  await create(page).click()
  await expectNew(page)
  await page.keyboard.type('Sugar push')
  const song = page.getByLabel('Song', { exact: true })
  await song.click()
  await page.keyboard.type('Some ')
  await expect.poll(() => me.savesWaiting).toBe(1)
  release()
  await expect(page).toHaveURL(/#\/drive\/[\w-]+$/)
  await expect(song).toBeFocused()
  await page.keyboard.type('song')
  await expect(song).toHaveValue('Some song')
  await synced(page)
  await expect.poll(async () => readDocument(await drive.contents.get(created()[0].id)!.text()).song).toBe('Some song')
  expect(created()).toHaveLength(1)
})

test('an empty private subfolder offers Create, and another edit than the title also creates the file there', async ({ page }) => {
  const { lessons, created } = await connect(page)
  await folder(page, 'Lessons').click()
  await expect(page.getByText('No files in your Drive folder “Lessons” yet. Choose Create to start a Breakdown here.')).toBeVisible()
  await create(page).click()
  await expectNew(page)
  await expect(dialog(page)).toHaveCount(0)
  await page.getByLabel('Song', { exact: true }).fill('A song')
  await synced(page)
  expect(created()).toMatchObject([{ name: 'New Breakdown.breakdown', parents: [lessons.id] }])
  await title(page).fill('Sugar push')
  await home(page)
  await expect(page.getByRole('navigation', { name: 'Drive folders' })).toContainText('Lessons')
  await expect(tiles(page)).toHaveText(['Sugar push'])
  expect(created().map(file => file.name)).toEqual(['Sugar push.breakdown'])
})

test('a video chosen for a new Breakdown is in the file from the start', async ({ page }) => {
  await page.route(/youtube(-nocookie)?\.com/, route => route.fulfill({ contentType: 'text/javascript', body: '' }))
  const { drive, created } = await connect(page)
  await create(page).click()
  await expectNew(page)
  await page.getByRole('button', { name: 'Add video' }).click()
  await dialog(page).getByLabel('YouTube link').fill('https://youtu.be/dQw4w9WgXcQ')
  const sent = writes(page)
  await dialog(page).getByRole('button', { name: 'Use link' }).click()
  await synced(page)
  expect(sent).toEqual(['POST', 'PUT'])
  expect(created()).toHaveLength(1)
  expect(readDocument(await drive.contents.get(created()[0].id)!.text()).video).toMatchObject({ kind: 'youtube' })
})

test('a shared folder shows who will see it, with Cancel and Create, before the editor', async ({ page }) => {
  const { partner, created } = await connect(page)
  await folder(page, 'With partner').click()
  await create(page).click()
  await expect(dialog(page)).toContainText('People with access to “With partner” will be able to see this Breakdown.')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(create(page)).toBeEnabled()
  await create(page).click()
  await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
  await expectNew(page)
  expect(created()).toHaveLength(0)
  await page.keyboard.type('Sugar push\n')
  await synced(page)
  await expect(dialog(page)).toHaveCount(0)
  expect(created()).toMatchObject([{ name: 'Sugar push.breakdown', parents: [partner.id] }])
})

test('a folder shared after it was shown gets the notice, and leaving is a no', async ({ page }) => {
  const { lessons, created } = await connect(page)
  await folder(page, 'Lessons').click()
  await expect(create(page)).toBeEnabled()
  lessons.shared = true
  await create(page).click()
  await expect(dialog(page)).toContainText('“Lessons”')
  await page.goto('#/library')
  await expect(dialog(page)).toHaveCount(0)
  expect(created()).toHaveLength(0)
})

test('a folder shared while the title is typed gets the notice before anything is created', async ({ page }) => {
  const { lessons, created } = await connect(page)
  await folder(page, 'Lessons').click()
  await create(page).click()
  await expectNew(page)
  await page.keyboard.type('Sugar push')
  lessons.shared = true
  await page.keyboard.press('Enter')
  await expect(dialog(page)).toContainText('“Lessons”')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('Not saved to Drive, because others can see the folder.')).toBeVisible()
  // Going on doesn't bring the question back.
  await page.getByLabel('Song', { exact: true }).fill('A song')
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.waitForTimeout(1500)
  await expect(dialog(page)).toHaveCount(0)
  expect(created()).toHaveLength(0)
  await page.getByRole('button', { name: 'Retry save' }).click()
  await dialog(page).getByRole('button', { name: 'Create', exact: true }).click()
  await synced(page)
  expect(created().map(file => file.name)).toEqual(['Sugar push.breakdown'])
})

test('a folder shared during the upload is reported in the editor', async ({ page }) => {
  const { lessons, created } = await connect(page)
  await folder(page, 'Lessons').click()
  await create(page).click()
  await expectNew(page)
  // The folder was checked by now.
  await page.route(uploads, route => {
    lessons.shared = true
    return route.fallback()
  }, { times: 1 })
  await page.keyboard.type('Sugar push\n')
  await expect(page.getByRole('alert')).toContainText('The folder of “Sugar push.breakdown” is shared, so other people may see this Breakdown')
  expect(created()).toHaveLength(1)
  // Going on in the library ends it.
  await home(page)
  await expect(page.getByRole('alert')).toContainText('is shared')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

for (const landed of [true, false]) {
  test('after a lost answer, the same file gets the latest ' + (landed ? '(Drive had it)' : '(it never arrived)'), async ({ page }) => {
    const { me, created } = await connect(page)
    await create(page).click()
    await expectNew(page)
    if (landed) {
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
      await page.keyboard.type('Sugar\n')
      await expect.poll(() => me.savesWaiting).toBe(1)
      await page.evaluate(() => (window as never as { __upload: XMLHttpRequest }).__upload.dispatchEvent(new ProgressEvent('error')))
      await expect(page.getByText('Save unconfirmed.')).toBeVisible()
      release()
    } else {
      await page.route(uploads, route => route.abort(), { times: 1 })
      await page.keyboard.type('Sugar\n')
      await expect(page.getByText('Save unconfirmed.')).toBeVisible()
    }
    expect(created()).toHaveLength(landed ? 1 : 0)
    await title(page).fill('Sugar push')
    await title(page).press('Enter')
    await synced(page)
    expect(created().map(file => file.name)).toEqual(['Sugar push.breakdown'])
  })
}

test('after closing the tab, the library offers what was typed, to open or discard', async ({ page, context }) => {
  const { me, created } = await connect(page)
  const reopen = async () => {
    const next = await context.newPage()
    await installFakeSignIn(next)
    await fakeDriveApi(next, { me })
    await next.goto('')
    await signInIfNeeded(next)
    return next
  }
  async function leaveBehind(tab: Page, text: string) {
    await create(tab).click()
    await expectNew(tab)
    await tab.keyboard.type(text)
    await tab.waitForTimeout(100)
    await tab.close()
  }
  await leaveBehind(page, 'Sugar push')
  expect(created()).toHaveLength(0)
  let next = await reopen()
  const row = (tab: Page) => tab.locator('.unfinished li')
  await expect(row(next)).toContainText('Sugar push')
  await expect(row(next)).toContainText('Not in Drive yet')
  expect(await next.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
  await next.getByRole('button', { name: 'Open Sugar push' }).click()
  await expect(title(next)).toHaveValue('Sugar push')
  await synced(next)
  expect(created().map(file => file.name)).toEqual(['Sugar push.breakdown'])
  await home(next)
  await expect(tiles(next)).toHaveText(['Sugar push'])
  await expect(row(next)).toHaveCount(0)

  await leaveBehind(next, 'Not wanted')
  next = await reopen()
  await next.getByRole('button', { name: 'Discard Not wanted' }).click()
  await expect(dialog(next)).toContainText('“Not wanted” is only in this browser')
  await dialog(next).getByRole('button', { name: 'Discard' }).click()
  await expect(row(next)).toHaveCount(0)
  await next.reload()
  await expect(tiles(next)).toHaveText(['Sugar push'])
  await expect(row(next)).toHaveCount(0)
  expect(created()).toHaveLength(1)
})

test('Discard in the library leaves a Breakdown alone that another tab is typing', async ({ page, context }) => {
  const { me, created } = await connect(page)
  await create(page).click()
  await expectNew(page)
  await page.keyboard.type('Sugar push')
  const sent = writes(page)
  const other = await context.newPage()
  await installFakeSignIn(other)
  await fakeDriveApi(other, { me })
  await other.goto('')
  await signInIfNeeded(other)
  await other.getByRole('button', { name: 'Discard Sugar push' }).click()
  await dialog(other).getByRole('button', { name: 'Discard' }).click()
  await expect(other.getByText('Another tab is editing this Breakdown. Discard the draft there.')).toBeVisible()
  await page.waitForTimeout(500)
  expect(sent).toEqual([])
  expect(created()).toHaveLength(0)
  await expect(title(page)).toHaveValue('Sugar push')
  await title(page).press('Enter')
  await synced(page)
  expect(created()).toHaveLength(1)
  // The other library lists it no longer as unsaved.
  await expect(other.locator('.unfinished li')).toHaveCount(0)
})

test('a sign-in that expires while the title is typed keeps it, and Reconnect goes on', async ({ page }) => {
  await page.clock.install()
  const { created } = await connect(page)
  await create(page).click()
  await expectNew(page)
  await page.keyboard.type('Sugar push')
  await page.clock.fastForward(3_600_000)
  await expect(page.getByText('Your unsaved edits are kept in this browser.')).toBeVisible()
  expect(created()).toHaveLength(0)
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await answerSignIn(page, { token: 'me', expiresIn: 3600 })
  await expect(title(page)).toHaveValue('Sugar push')
  await page.clock.runFor(1000)
  await synced(page)
  expect(created().map(file => file.name)).toEqual(['Sugar push.breakdown'])
})

test('coming back online with the title in use sends nothing', async ({ page }) => {
  const { created } = await connect(page)
  await create(page).click()
  await expectNew(page)
  await page.keyboard.type('Sug')
  const sent = writes(page)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.waitForTimeout(1500)
  expect(sent).toEqual([])
  expect(created()).toHaveLength(0)
})

test('a new Breakdown that another tab goes on with is created once, and opens in both', async ({ page, context }) => {
  const { me, created } = await connect(page)
  await create(page).click()
  await expectNew(page)
  await page.keyboard.type('Sugar push')
  const offline = (route: Route) => route.abort()
  await page.route(uploads, offline)
  const other = await context.newPage()
  await installFakeSignIn(other)
  await fakeDriveApi(other, { me })
  await other.goto(page.url())
  await signInIfNeeded(other, false)
  await expect(page.getByText('Editing moved to another tab.')).toBeVisible({ timeout: 10_000 })
  await expect(title(other)).toHaveValue('Sugar push')
  await synced(other)
  expect(created()).toHaveLength(1)
  await page.unroute(uploads, offline)
  await page.getByRole('button', { name: 'Edit here' }).click()
  await expect(title(page)).toHaveValue('Sugar push')
  await synced(page)
  await title(page).fill('Whip')
  await title(page).press('Enter')
  await synced(page)
  expect(created().map(file => file.name)).toEqual(['Whip.breakdown'])
})

for (const from of ['its address', 'the library']) {
  test('a second tab that opens a new Breakdown from ' + from + ' goes on with the file that the first one creates', async ({ page, context }) => {
    const { me, created } = await connect(page)
    await create(page).click()
    await expectNew(page)
    await page.keyboard.type('Sugar push')
    const other = await context.newPage()
    await installFakeSignIn(other)
    await fakeDriveApi(other, { me })
    await other.goto(from === 'its address' ? page.url() : '')
    if (from === 'the library') {
      await signInIfNeeded(other)
      await other.getByRole('button', { name: 'Open Sugar push' }).click()
    }
    await expect(page.getByText('Editing moved to another tab.')).toBeVisible({ timeout: 10_000 })
    await synced(other)
    await expect(other).toHaveURL(/#\/drive\/[\w-]+$/)
    if (from === 'its address') {
      await expect(other.getByRole('heading', { name: 'Sugar push' })).toBeVisible()
      await other.getByRole('button', { name: 'Edit Breakdown' }).click()
    }
    await expect(title(other)).toHaveValue('Sugar push')
    await title(other).fill('Whip')
    await title(other).press('Enter')
    await expect.poll(() => created().map(file => file.name)).toEqual(['Whip.breakdown'])
    await synced(other)
    await home(other)
    await expect(tiles(other)).toHaveText(['Whip'])
  })
}

/** Drive takes every new file, or not, and its answer is always lost. */
async function loseSaves(page: Page, drive: FakeDrive, landed: boolean) {
  await page.route('https://www.googleapis.com/session/**', async route => {
    if (landed) {
      const id = route.request().url().split('/').pop()!
      const data = new Blob([route.request().postData()!], { type: 'application/json' })
      const parent = drive.files.find(file => file.name === 'Breakdowns')!.id
      await drive.upload({ id, create: { parent, name: 'Sugar.breakdown' }, data }, new AbortController().signal)
    }
    await route.abort()
  })
  // The fake registers its own route for the session, which would come first.
  await page.route(uploads, route => route.fulfill({ status: 200, headers: {
    Location: 'https://www.googleapis.com/session/' + route.request().postDataJSON().id, 'Access-Control-Expose-Headers': 'Location',
  } }))
}

for (const landed of [true, false]) {
  test('leaving and discarding after a lost answer says what is known ' + (landed ? '(Drive had it)' : '(it never arrived)'), async ({ page }) => {
    const { drive, created } = await connect(page)
    await create(page).click()
    await expectNew(page)
    await loseSaves(page, drive, landed)
    await page.keyboard.type('Sugar\n')
    await expect(page.getByText('Save unconfirmed.')).toBeVisible()
    await expect(page.getByText('Not confirmed in Drive')).toBeVisible()
    await home(page)
    await expect(dialog(page)).toContainText('Google Drive hasn’t confirmed it.')
    await dialog(page).getByRole('button', { name: 'Leave' }).click()
    await expect(page.locator('.unfinished li')).toContainText('Not confirmed in Drive')
    await page.getByRole('button', { name: 'Discard Sugar' }).click()
    await expect(dialog(page)).toContainText(landed ? '“Sugar” is in Google Drive and stays there.' : '“Sugar” was sent to Google Drive without an answer.')
    await dialog(page).getByRole('button', { name: 'Discard' }).click()
    await expect(page.locator('.unfinished li')).toHaveCount(0)
    await expect(tiles(page)).toHaveText(landed ? ['Sugar'] : [])
    expect(created()).toHaveLength(landed ? 1 : 0)
  })
}

for (const landed of [true, false]) {
  test('Discard draft in the editor after a lost answer never touches that file again ' + (landed ? '(Drive had it)' : '(it never arrived)'), async ({ page }) => {
    const { drive, created } = await connect(page)
    await create(page).click()
    await expectNew(page)
    const address = page.url()
    await loseSaves(page, drive, landed)
    await page.keyboard.type('Sugar\n')
    await expect(page.getByText('Not confirmed in Drive')).toBeVisible()
    await page.getByRole('button', { name: 'Discard draft' }).click()
    await expect(dialog(page)).toContainText('If it arrived, it stays there')
    await dialog(page).getByRole('button', { name: 'Discard draft' }).click()
    // There is nothing to go on typing in.
    await expect(create(page)).toBeEnabled()
    await expect(page).toHaveURL(/#\/$/)
    await expect(page.locator('.unfinished li')).toHaveCount(0)
    await page.getByRole('button', { name: 'Refresh' }).click()
    await expect(tiles(page)).toHaveText(landed ? ['Sugar'] : [])
    // The old address is the file, or nothing. It isn't a new Breakdown any more.
    await page.goto(address)
    if (landed) await expect(page.getByRole('heading', { name: 'Sugar' })).toBeVisible()
    else await expect(create(page)).toBeEnabled()
    // The next one has an ID of its own.
    await page.goto('#/')
    await create(page).click()
    await expectNew(page)
    expect(page.url()).not.toBe(address)
    expect(created().map(file => file.name)).toEqual(landed ? ['Sugar.breakdown'] : [])
  })
}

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
  await page.keyboard.type('Sugar push')
  await home(page)
  await page.getByRole('button', { name: 'Recent on Drive' }).click()
  await expect(create(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Breakdowns', exact: true }).click()
  await page.getByLabel('Actions for Sugar push.breakdown').click()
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
  await expect(page.locator('.local .card-link h2').first()).toHaveText('New Breakdown')
})
