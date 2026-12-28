import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/seed'
import { readDocument } from '../src/lib/driveDocuments'
import { connect, expectSynced, loseConnection, person, refuseSaves, useDrive } from './fakeGoogle'
import { anotherTab, expect, expectSegments, expectSaved, openMenu, openWith, segment, practiceVideo, test, tile } from './fixtures'

const title = (page: Page) => page.getByLabel('Breakdown title')
const moved = (page: Page) => page.getByText('Editing moved to another tab.')
async function rename(page: Page, text: string) {
  await title(page).fill(text)
  await title(page).press('Enter')
}
const breakdown = makeBreakdown({ title: 'Routine', patterns: [makeSegment({ title: 'Whip' }), makeSegment({ title: 'Anchor' })] })

/** Ana's Breakdown in Drive, open in the editor of one tab. */
async function openRoutine(page: Page) {
  const ana = person('ana')
  await ana.save('routine', breakdown)
  await useDrive(page, ana)
  await page.goto('')
  await connect(page, ana)
  await tile(page, 'Routine').getByRole('link').click()
  await expect(title(page)).toHaveValue('Routine')
  return ana
}

test('two tabs follow each other, and competing edits leave both versions', async ({ page }) => {
  await openWith(page, [breakdown], '#/breakdown/Routine')
  await page.getByRole('button', { name: 'Add Video' }).click()
  await page.getByLabel('Open a Video from this device').setInputFiles(practiceVideo)
  await expectSaved(page)
  const other = await anotherTab(page, '#/breakdown/Routine')
  await rename(other, 'Renamed')
  await expect(title(page)).toHaveValue('Renamed')

  // A Cut session ends when its Segments change, because its Undo no longer fits.
  await page.getByRole('button', { name: 'Cut times' }).click()
  await expect(page.getByRole('button', { name: 'Skip' })).toBeVisible()
  await other.getByRole('button', { name: '+ Add Segment at end' }).click()
  await expectSegments(page, ['Whip', 'Anchor', 'New Segment'])

  // Neither hears of the other's edit, as when both save at once.
  for (const tab of [page, other]) await tab.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
  for (const [tab, notes] of [[page, 'From here'], [other, 'From there']] as const) {
    await (await segment(tab, 'Whip')).getByRole('button', { name: '+ Notes' }).click()
    await tab.getByLabel('Segment notes').fill(notes)
    if (tab === page) await expectSaved(page)
  }
  await expect(other.getByText('“Renamed (conflicting copy)” has your edits. Another tab changed the original too, and both were kept.')).toBeVisible()
  await page.goto('')
  await page.reload()
  await expect(tile(page, 'Renamed')).toBeVisible()
  const notes: string[] = []
  for (const name of ['Renamed', 'Renamed (conflicting copy)']) {
    await tile(page, name).getByRole('link').click()
    notes.push(await page.getByLabel('Segment notes').inputValue())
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
  // A tab that closed earlier left a draft of its own.
  await other.evaluate(() => {
    const [key, draft] = Object.entries(localStorage).find(([key]) => key.includes('drive:draft:'))!
    const older = JSON.parse(draft)
    older.plans[0].title = 'Left behind'
    localStorage.setItem(key + '-older', JSON.stringify({ ...older, baseHash: 'an earlier revision', sentHash: undefined }))
  })
  await page.getByRole('button', { name: 'Edit here' }).click()
  await expect(title(page)).toHaveValue('Typed offline')
  await expect(moved(other)).toBeVisible()
  await reconnect()
  await expectSynced(page)
  await expect(other.getByRole('heading', { name: 'Typed offline' })).toBeVisible()
  expect((await ana.saved('routine')).title).toBe('Typed offline')

  // That one comes up before the Breakdown can be deleted.
  await openMenu(page, 'More')
  await page.getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(page.getByText('This Breakdown has other unsaved edits in this browser. Save or discard them before deleting it.')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(title(page)).toHaveValue('Left behind')
  await page.getByRole('button', { name: 'Keep both' }).click()
  await expect(title(page)).toHaveValue('Typed offline')
  expect(ana.names()).toEqual(['Typed offline.breakdown', 'Left behind (conflicting copy).breakdown'])

  // Edits that exist nowhere but in this tab are not taken from it.
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') } })
  const allowSaves = await refuseSaves(page)
  await rename(page, 'Only here')
  await expect(page.getByText('Draft storage failed. Keep this tab open and retry saving.')).toBeVisible()
  await other.getByRole('button', { name: 'Edit Breakdown' }).click()
  await expect(other.getByText('Another tab has edits that could not be stored. Save or discard them there, then try again.')).toBeVisible()
  await expect(title(page)).toHaveValue('Only here')
  await allowSaves()
  await page.getByRole('button', { name: 'Retry save' }).click()
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Only here')
})

test.describe('with a tab that is silent', () => {
  test.use({ timings: { saveHere: 10, saveInDrive: 10, checkDrive: 100, silentTab: 100 } })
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
      const until = Date.now() + 1200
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
})

test('Keep both saves the draft beside the changed original', async ({ page }) => {
  const ana = await openRoutine(page)
  const reconnect = await loseConnection(page)
  await rename(page, 'Mine')
  await expect(page.getByText('Unsaved edits')).toBeVisible()
  await ana.save('routine', { ...breakdown, description: 'From the phone' })
  await reconnect()
  await page.getByRole('button', { name: 'Keep both' }).click()
  await expect(page.getByText('Both versions are saved. This is the one from Drive.')).toBeVisible()
  await expect(title(page)).toHaveValue('Routine')
  await expect(page.getByLabel('Breakdown description')).toHaveValue('From the phone')
  expect(await ana.saved('routine')).toMatchObject({ title: 'Routine', description: 'From the phone' })
  await page.getByRole('button', { name: 'Open “Mine (conflicting copy)”' }).click()
  await expect(page.getByRole('heading', { name: 'Mine (conflicting copy)' })).toBeVisible()
  await page.getByRole('link', { name: 'All Breakdowns' }).click()
  await expect(tile(page, 'Routine')).toBeVisible()
  await expect(tile(page, 'Mine (conflicting copy)')).toBeVisible()
  expect(ana.names()).toHaveLength(2)
})
