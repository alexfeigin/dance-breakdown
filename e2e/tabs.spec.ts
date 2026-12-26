import type { Page } from '@playwright/test'
import { makeBreakdown, makePattern } from '../src/lib/seed'
import { readDocument } from '../src/lib/driveDocuments'
import { connect, expectSynced, loseConnection, person, refuseSaves, useDrive } from './fakeGoogle'
import { anotherTab, expect, expectPatterns, expectSaved, openMenu, openWith, pattern, practiceVideo, test, tile } from './fixtures'

const title = (page: Page) => page.getByLabel('Breakdown title')
const moved = (page: Page) => page.getByText('Editing moved to another tab.')
async function rename(page: Page, text: string) {
  await title(page).fill(text)
  await title(page).press('Enter')
}
const plan = makeBreakdown({ title: 'Routine', patterns: [makePattern({ title: 'Whip' }), makePattern({ title: 'Anchor' })] })

/** Ana's Breakdown in Drive, open in the editor of one tab. */
async function openRoutine(page: Page) {
  const ana = person('ana')
  await ana.save('routine', plan)
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  await expect(title(page)).toHaveValue('Routine')
  return ana
}

test('two tabs follow each other, and competing edits leave both versions', async ({ page }) => {
  await openWith(page, [plan], '#/breakdown/Routine')
  await openMenu(page, 'Add video')
  await page.getByLabel('Open a video from this device…').setInputFiles(practiceVideo)
  await expectSaved(page)
  const other = await anotherTab(page, '#/breakdown/Routine')
  await rename(other, 'Renamed')
  await expect(title(page)).toHaveValue('Renamed')

  // A Cut session ends when its patterns change, because its Undo no longer fits.
  await page.getByRole('button', { name: 'Cut times' }).click()
  await expect(page.getByRole('button', { name: 'Skip' })).toBeVisible()
  await other.getByRole('button', { name: '+ Add pattern at end' }).click()
  await expectPatterns(page, ['Whip', 'Anchor', 'New pattern'])

  // Neither hears of the other's edit, as when both save at once.
  for (const tab of [page, other]) await tab.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
  for (const [tab, notes] of [[page, 'From here'], [other, 'From there']] as const) {
    await (await pattern(tab, 'Whip')).getByRole('button', { name: '+ Notes' }).click()
    await tab.getByLabel('Pattern notes').fill(notes)
    if (tab === page) await expectSaved(page)
  }
  await expect(other.getByText('“Renamed (conflicting copy)” has your edits. Another tab changed the original too, and both were kept.')).toBeVisible()
  await page.goto('')
  await page.reload()
  await expect(tile(page, 'Renamed')).toBeVisible()
  const notes: string[] = []
  for (const name of ['Renamed', 'Renamed (conflicting copy)']) {
    await tile(page, name).getByRole('link').click()
    notes.push(await page.getByLabel('Pattern notes').inputValue())
    await page.goto('')
  }
  expect(notes.sort()).toEqual(['From here', 'From there'])
})

test('editing moves to the tab that asks for it, with the last edits', async ({ page }) => {
  const ana = await openRoutine(page)
  const other = await anotherTab(page, '#/drive/routine')
  await expect(other.getByRole('button', { name: 'Edit Breakdown' })).toBeVisible()
  await title(page).fill('Typed in the first tab')
  await other.getByRole('button', { name: 'Edit Breakdown' }).click()
  await expect(title(other)).toHaveValue('Typed in the first tab')
  await expect(moved(page)).toBeVisible()
  await expect(title(page)).toHaveCount(0)
  expect((await ana.saved('routine')).title).toBe('Typed in the first tab')

  // Edits that Drive couldn't take move along.
  const reconnect = await loseConnection(page)
  await rename(other, 'Typed offline')
  await expect(other.getByText('Unsaved edits')).toBeVisible()
  await page.getByRole('button', { name: 'Edit here' }).click()
  await expect(title(page)).toHaveValue('Typed offline')
  await expect(moved(other)).toBeVisible()
  await reconnect()
  await expectSynced(page)
  await expect(other.getByRole('heading', { name: 'Typed offline' })).toBeVisible()
  expect((await ana.saved('routine')).title).toBe('Typed offline')
})

test('a tab that does not answer loses editing and writes nothing more', async ({ page }) => {
  const ana = await openRoutine(page)
  const sent: string[] = []
  page.on('request', request => { if (request.method() === 'PUT') sent.push(readDocument(request.postData()!).title) })
  const other = await anotherTab(page, '#/drive/routine')
  await expect(other.getByRole('button', { name: 'Edit Breakdown' })).toBeVisible()
  const allowSaves = await refuseSaves(page)
  await rename(page, 'Before freezing')
  await expect(page.getByRole('button', { name: 'Retry save' })).toBeEnabled()
  // Busy, so it neither answers nor hears that it lost editing. Then it saves right away.
  const started = page.waitForEvent('console', message => message.text() === 'frozen')
  const frozen = page.getByRole('button', { name: 'Retry save' }).evaluate((save: HTMLButtonElement) => {
    console.log('frozen')
    const until = Date.now() + 4000
    while (Date.now() < until);
    save.click()
  })
  await started
  await allowSaves()
  await other.getByRole('button', { name: 'Edit Breakdown' }).click()
  await expect(title(other)).toHaveValue('Before freezing')
  await rename(other, 'Successor')
  await expectSynced(other)
  await frozen
  await expect(moved(page)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Successor' })).toBeVisible()
  expect(sent).toEqual([])
  expect((await ana.saved('routine')).title).toBe('Successor')
})

test('Keep both saves the draft beside the changed original', async ({ page }) => {
  const ana = await openRoutine(page)
  const reconnect = await loseConnection(page)
  await rename(page, 'Mine')
  await expect(page.getByText('Unsaved edits')).toBeVisible()
  await ana.save('routine', { ...plan, description: 'From the phone' })
  await reconnect()
  await page.getByRole('button', { name: 'Keep both' }).click()
  await expect(page.getByText('Both versions are saved. This is the one from Drive.')).toBeVisible()
  await expect(title(page)).toHaveValue('Routine')
  await expect(page.getByLabel('Breakdown description')).toHaveValue('From the phone')
  expect(await ana.saved('routine')).toMatchObject({ title: 'Routine', description: 'From the phone' })
  await page.getByRole('link', { name: 'Open “Mine (conflicting copy)”' }).click()
  await expect(page.getByRole('heading', { name: 'Mine (conflicting copy)' })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await expect(tile(page, 'Routine')).toBeVisible()
  await expect(tile(page, 'Mine (conflicting copy)')).toBeVisible()
  expect(ana.names()).toHaveLength(2)
})
