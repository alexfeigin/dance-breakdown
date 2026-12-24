import type { Page, Route } from '@playwright/test'
import { downloadFrom, expect, importFile, openMenu, readDownload, seedStorage, test } from './fixtures'
import { account, answerSignIn, fakeDriveApi, hold, installFakePicker, pickerWindows } from './fakeGoogle'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { exportBreakdown } from '../src/lib/transfer'

const { signal } = new AbortController()
const lesson = (title: string) => makeBreakdown({ title, patterns: [makePattern({ title: title + ' turn' })] })
const local = (page: Page) => page.locator('.local')
const titles = (page: Page, place = '.local') => page.locator(place + ' .card-link h2')
const folder = (page: Page, name: string, place = '.local') => page.locator(place + ' .folders').getByRole('button', { name, exact: true })
const trail = (page: Page) => page.getByRole('navigation', { name: 'Local folders' })
const dialog = (page: Page) => page.getByRole('dialog')

async function choose(page: Page, title: string, action: string, place = '.local') {
  const tile = page.locator(place + ' .breakdown-card').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
  await tile.locator('summary').click()
  await tile.getByRole('button', { name: action }).click()
}
async function newFolder(page: Page, name: string) {
  await local(page).getByRole('button', { name: 'New folder' }).click()
  await expect(page.getByLabel('Folder name')).toBeFocused()
  await page.getByLabel('Folder name').fill(name)
  await page.keyboard.press('Enter')
  await expect(folder(page, name)).toBeVisible()
}
const saved = (page: Page) => expect(page.locator('.status')).toHaveText('Saved on this browser')

test('create local folders, move a Breakdown in and out, and find everything after a reload', async ({ page }) => {
  await seedStorage(page, { plans: [lesson('Turn'), lesson('Spin')], library: [] })
  await page.goto('')
  await newFolder(page, 'Lessons')
  await folder(page, 'Lessons').click()
  await expect(page.getByText('Nothing in “Lessons” yet.')).toBeVisible()
  await newFolder(page, 'Spring/Summer')
  await trail(page).getByText('On this browser').click()

  await choose(page, 'Turn', 'Move to folder')
  await expect(page.getByRole('button', { name: 'Move here' })).toBeDisabled()
  await folder(page, 'Lessons').click()
  await folder(page, 'Spring/Summer').click()
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(titles(page)).toHaveText(['Turn'])
  await saved(page)
  await page.reload()
  await expect(trail(page)).toHaveText(/On this browser\s*Lessons\s*Spring\/Summer/)
  await expect(titles(page)).toHaveText(['Turn'])
  // Opening it and coming back returns here, and its address didn't change.
  await titles(page).click()
  await expect(page).toHaveURL(/#\/breakdown\/turn\/view$/i)
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await expect(titles(page)).toHaveText(['Turn'])

  await choose(page, 'Turn', 'Move to folder')
  await trail(page).getByText('On this browser').click()
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(titles(page)).toHaveCount(2)
  await page.getByRole('button', { name: 'Create on this browser' }).click()
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await saved(page)
  await page.reload()
  await expect(titles(page)).toHaveCount(3)
  await expect(folder(page, 'Lessons')).toBeVisible()
})

test('a folder moves with its Breakdowns, search looks in every folder, and a new Breakdown starts in the open one', async ({ page }) => {
  await seedStorage(page, { plans: ['Turn', 'Spin', 'Whip', 'Tuck'].map(lesson), library: [] })
  await page.goto('')
  await newFolder(page, 'Lessons')
  await newFolder(page, 'Archive')
  await choose(page, 'Turn', 'Move to folder')
  await folder(page, 'Lessons').click()
  await page.getByRole('button', { name: 'Move here' }).click()
  await trail(page).getByText('On this browser').click()

  await page.getByLabel('Actions for Lessons').click()
  await page.getByRole('button', { name: 'Move to folder' }).click()
  await expect(folder(page, 'Lessons')).toBeDisabled()
  await folder(page, 'Archive').click()
  await page.getByRole('button', { name: 'Move here' }).click()
  await expect(folder(page, 'Lessons')).toBeVisible()

  await page.getByLabel('Search Breakdowns').fill('turn turn')
  await expect(titles(page)).toHaveText(['Turn'])
  await expect(local(page).locator('.filename')).toHaveText('Archive / Lessons')
  await expect(page.locator('.folders')).toHaveCount(0)
  await page.getByLabel('Search Breakdowns').fill('')

  await page.getByRole('button', { name: 'Create on this browser' }).click()
  await expect(page.getByLabel('Breakdown title')).toBeFocused()
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await expect(titles(page)).toHaveText(['New breakdown'])
  await expect(trail(page)).toContainText('Archive')

  // A name that is taken is refused, and what was typed stays.
  await trail(page).getByText('On this browser').click()
  await local(page).getByRole('button', { name: 'New folder' }).click()
  await page.getByLabel('Folder name').fill('archive')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('alert')).toHaveText('There is already a folder named “archive” here.')
  await expect(page.getByLabel('Folder name')).toHaveValue('archive')
})

test('a backup brings folders to another browser, and an old one opens at the top level', async ({ page, browser, baseURL }) => {
  await page.goto('')
  await importFile(page, 'old.json', JSON.stringify(exportBreakdown(lesson('Turn'))))
  await newFolder(page, 'Empty')
  await newFolder(page, 'Lessons')
  await choose(page, 'Turn', 'Move to folder')
  await folder(page, 'Lessons').click()
  await page.getByRole('button', { name: 'Move here' }).click()
  await openMenu(page, 'Backup')
  const backup = await readDownload(await downloadFrom(page, () => page.getByRole('button', { name: 'Export everything (.json)' }).click()))

  const context = await browser.newContext({ baseURL })
  const other = await context.newPage()
  await other.goto('')
  await importFile(other, 'backup.json', backup)
  await expect(folder(other, 'Empty')).toBeVisible()
  await folder(other, 'Lessons').click()
  await expect(titles(other)).toHaveText(['Turn'])
  await context.close()
})

/** A signed-in account with an empty workspace, and one local Breakdown in Lessons / Footwork. */
async function connect(page: Page) {
  const me = account('me', 'me@example.test')
  const { drive } = me
  const root = drive.seedFolder('root', 'Dance Breakdown', true)
  const docs = drive.seedFolder(root.id, 'Breakdowns', true)
  drive.seedFolder(root.id, 'Videos', true)
  await fakeDriveApi(page, { me })
  await seedStorage(page, { plans: [{ ...lesson('Turn'), folder: ['Lessons', 'Footwork'] }], library: [] })
  await page.goto('')
  const start = async () => {
    await page.getByRole('button', { name: 'Google Drive', exact: true }).click()
    await answerSignIn(page, { token: 'me', expiresIn: 3600 })
    await expect(page.getByText('me@example.test')).toBeVisible()
    await folder(page, 'Lessons').click()
    await folder(page, 'Footwork').click()
  }
  const named = (name: string) => drive.files.filter(file => file.name === name)
  return { me, drive, docs, start, named }
}

test('saving to Drive reuses and creates folders, and Save locally brings the path back', async ({ page }) => {
  const { drive, docs, start, named } = await connect(page)
  const lessons = drive.seedFolder(docs.id, 'lessons', true)
  await start()
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(dialog(page)).toContainText('“Breakdowns / lessons / Footwork” in me@example.test')
  await expect(dialog(page)).toContainText('The folder “Footwork” will be created.')
  await dialog(page).getByRole('button', { name: 'Cancel' }).click()
  await expect(page.locator('.save-row')).toBeHidden()
  expect(named('Footwork')).toEqual([])

  await choose(page, 'Turn', 'Save to Google Drive')
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await expect(titles(page)).toHaveCount(0)
  // The local folder stays.
  await expect(trail(page)).toContainText('Footwork')
  expect(named('Lessons')).toEqual([])
  expect(named('Footwork')).toMatchObject([{ parents: [lessons.id] }])
  expect(named('Turn.breakdown')).toMatchObject([{ parents: [named('Footwork')[0].id] }])

  await folder(page, 'lessons', '.drive').click()
  await folder(page, 'Footwork', '.drive').click()
  await expect(titles(page, '.drive')).toHaveText(['Turn'])
  await choose(page, 'Turn', 'Duplicate', '.drive')
  await dialog(page).getByLabel(/This browser/).check()
  await dialog(page).getByRole('button', { name: 'Save locally' }).click()
  await expect(dialog(page).getByText('Copy saved in this browser.')).toBeVisible()
  await dialog(page).getByRole('button', { name: 'Close' }).click()
  await expect(trail(page)).toHaveText(/On this browser\s*Lessons\s*Footwork/)
  await expect(titles(page)).toHaveText(['Turn'])
})

test('a new top-level folder gets its Drive tile without a refresh', async ({ page }) => {
  const { start } = await connect(page)
  await start()
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(dialog(page)).toContainText('The folders “Lessons” and “Footwork” will be created.')
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await folder(page, 'Lessons', '.drive').click()
  await folder(page, 'Footwork', '.drive').click()
  await expect(titles(page, '.drive')).toHaveText(['Turn'])
})

test('a folder made by hand in Drive can be chosen in Google Picker instead of making a second one', async ({ page }) => {
  const { drive, docs, start, named } = await connect(page)
  const lessons = drive.seedFolder(docs.id, 'Lessons', true)
  drive.handmade.add(lessons.id)
  await start()
  await installFakePicker(page, ['cancel', [lessons.id]])
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(dialog(page)).toContainText('The folders “Lessons” and “Footwork” will be created.')
  await dialog(page).getByRole('button', { name: 'Choose an existing folder' }).click()
  // Cancelling Picker returns to the same question.
  await expect(dialog(page)).toContainText('The folders “Lessons” and “Footwork” will be created.')
  await dialog(page).getByRole('button', { name: 'Choose an existing folder' }).click()
  await expect(dialog(page)).toContainText('The folder “Footwork” will be created.')
  expect((await pickerWindows(page)).map(item => item.parent)).toEqual([docs.id, docs.id])
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await expect(titles(page)).toHaveCount(0)
  expect(named('Lessons')).toHaveLength(1)
  expect(named('Footwork')).toMatchObject([{ parents: [lessons.id] }])
  await folder(page, 'Lessons', '.drive').click()
  await folder(page, 'Footwork', '.drive').click()
  await expect(titles(page, '.drive')).toHaveText(['Turn'])
})

test('a retry shows the tile of a folder that the failed try had created', async ({ page }) => {
  const { start, named } = await connect(page)
  await start()
  const uploads = 'https://www.googleapis.com/upload/drive/v3/**'
  const refuse = (route: Route) => route.fulfill({ status: 500, json: {} })
  await page.route(uploads, refuse)
  await choose(page, 'Turn', 'Save to Google Drive')
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await expect(page.locator('.save-row')).toContainText('Browser copy kept.')
  await page.unroute(uploads, refuse)
  await page.locator('.save-row').getByRole('button', { name: 'Dismiss' }).click()
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(dialog(page)).not.toContainText('will be created')
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await expect(titles(page)).toHaveCount(0)
  await expect(page.locator('.drive .folders .tile')).toHaveCount(1)
  await folder(page, 'Lessons', '.drive').click()
  await folder(page, 'Footwork', '.drive').click()
  await expect(titles(page, '.drive')).toHaveText(['Turn'])
  expect(named('Lessons')).toHaveLength(1)
})

test('several folders with one name are told apart by what is in them', async ({ page }) => {
  const { drive, docs, start, named } = await connect(page)
  const [first, second] = [drive.seedFolder(docs.id, 'Lessons', true), drive.seedFolder(docs.id, 'Lessons', true)]
  await drive.upload({ id: 'old', create: { parent: second.id, name: 'Old class.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(lesson('Old class')))], { type: 'application/json' }) }, signal)
  await start()
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(dialog(page).getByRole('button', { name: 'Use this folder' })).toBeDisabled()
  await expect(dialog(page).getByLabel(/Nothing in it that this app can see/)).toBeVisible()
  await dialog(page).getByLabel(/Old class/).check()
  await dialog(page).getByRole('button', { name: 'Use this folder' }).click()
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await expect(titles(page)).toHaveCount(0)
  expect(named('Footwork')).toMatchObject([{ parents: [second.id] }])
  expect(drive.files.filter(file => file.parents?.includes(first.id))).toEqual([])
})

test('a shared folder is not used, and the confirmation says why', async ({ page }) => {
  const { drive, docs, start, named } = await connect(page)
  drive.seedFolder(docs.id, 'Lessons', true).shared = true
  await start()
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(dialog(page)).toContainText('to “Breakdowns” in me@example.test')
  await expect(dialog(page)).toContainText('other people can open “Lessons”')
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await expect(titles(page, '.drive')).toHaveText(['Turn'])
  expect(named('Turn.breakdown')).toMatchObject([{ parents: [docs.id] }])
  expect(named('Footwork')).toEqual([])
})

test('while a Breakdown is saved its folder cannot move, and cancelling the lookup says nothing was wrong', async ({ page }) => {
  const { me, drive, start } = await connect(page)
  await start()
  const release = hold(me)
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(page.locator('.save-row')).toContainText('Checking your folders in Drive…')
  await page.getByRole('button', { name: 'Cancel upload' }).click()
  await expect(page.locator('.save-row')).toBeHidden()
  release()

  let go!: () => void
  const gate = new Promise<void>(resolve => { go = resolve })
  const upload = drive.upload.bind(drive)
  drive.upload = async (...args) => { await gate; return upload(...args) }
  await choose(page, 'Turn', 'Save to Google Drive')
  await dialog(page).getByRole('button', { name: 'Save to Drive' }).click()
  await expect(page.getByText('Saving Breakdown…')).toBeVisible()
  await trail(page).getByText('On this browser').click()
  await local(page).getByLabel('Actions for Lessons').click()
  await expect(local(page).getByRole('button', { name: 'Move to folder' })).toBeDisabled()
  await expect(local(page).getByText('A Breakdown in it is being saved to Google Drive.')).toBeVisible()
  go()
  await expect(page.locator('.save-row')).toBeHidden()
  await expect(local(page).getByRole('button', { name: 'Move to folder' })).toBeEnabled()
})

test('a listing that fails keeps the browser copy and creates nothing', async ({ page }) => {
  const { drive, start, named } = await connect(page)
  await start()
  drive.incompleteSearch = true
  await choose(page, 'Turn', 'Save to Google Drive')
  await expect(page.locator('.save-row')).toContainText('incomplete results. Try again. Browser copy kept.')
  await expect(dialog(page)).toHaveCount(0)
  await expect(titles(page)).toHaveText(['Turn'])
  expect(named('Lessons')).toEqual([])
})
