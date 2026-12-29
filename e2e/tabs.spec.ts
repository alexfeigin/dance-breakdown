import type { Page } from '@playwright/test'
import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import { readDocument } from '../src/lib/drive/driveDocuments'
import { connect, expectSynced, loseConnection, person, refuseSaves, useDrive } from './fakeGoogle'
import { anotherTab, choose, expect, expectSegments, expectSaved, keep, openMenu, openWith, segment, practiceVideo, test, tile, version } from './fixtures'

const title = (page: Page) => page.getByLabel('Breakdown title')
const moved = (page: Page) => page.getByText('Editing moved to another tab.')
async function rename(page: Page, text: string) {
  await title(page).fill(text)
  await title(page).press('Enter')
}
const breakdown = makeBreakdown({ title: 'Routine', patterns: [makeSegment({ title: 'Whip' }), makeSegment({ title: 'Anchor' })] })
/** Competing edits: the tabs save without hearing of each other, as when both do at once. */
const silence = async (...tabs: Page[]) => {
  for (const tab of tabs) await tab.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {} })
}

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

test('two tabs follow each other, and competing edits wait for a choice', async ({ page }) => {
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

  await silence(page, other)
  for (const [tab, notes] of [[page, 'From here'], [other, 'From there']] as const) {
    await (await segment(tab, 'Whip')).getByRole('button', { name: '+ Notes' }).click()
    await tab.getByLabel('Segment notes').fill(notes)
    if (tab === page) await expectSaved(page)
  }
  // Nothing was replaced and there is no second Breakdown, also after a reload. The user can tell the versions apart.
  await expect(version(other, 'The other version')).toContainText('From there')
  await page.goto('')
  await page.reload()
  await expect(page.getByRole('listitem').getByRole('heading')).toHaveText(['Renamed'])
  await expect(tile(page, 'Renamed')).toContainText('Two versions')
  await tile(page, 'Renamed').getByRole('link').click()
  await expect(version(page, 'The version on screen')).toContainText('From here')
  await expect(title(page)).toHaveCount(0)
  await keep(page, 'The other version', 'Cancel')
  await keep(page, 'The other version')
  await expect(page.getByLabel('Segment notes')).toHaveValue('From there')
  await page.reload()
  await expect(page.getByLabel('Segment notes')).toHaveValue('From there')
  await expect(version(page, 'The other version')).toHaveCount(0)

  // Now two Segments have the same name, and one tab changes their order.
  await (await segment(page, 'Anchor')).getByRole('combobox').fill('Whip')
  await page.getByRole('article').nth(1).getByRole('button', { name: '+ Notes' }).click()
  await page.getByLabel('Segment notes').nth(1).fill('Slowly')
  await expectSaved(page)
  await other.goto('')
  await other.goto(page.url())
  await other.reload()
  await expectSegments(other, ['Whip', 'Whip', 'New Segment'])
  await silence(page, other)
  await choose(page.getByRole('article').first(), 'Segment actions', 'Move down')
  await expectSaved(page)
  await other.getByLabel('Song').fill('Lucy')
  await expect(version(other, 'The other version')).toContainText('Lucy')
  const [mine, theirs] = ['The version on screen', 'The other version'].map(name => version(other, name))
  await expect(mine).toContainText(/1\. Whip · Notes: Slowly\s*2\. Whip · Notes: From there/)
  await expect(theirs).toContainText(/1\. Whip · Notes: From there\s*2\. Whip · Notes: Slowly/)
  await keep(other, 'The other version', 'Cancel')
  await expect(theirs).toBeVisible()
  await keep(other, 'The version on screen')
  await expect(other.getByLabel('Segment notes').first()).toHaveValue('Slowly')
  await other.reload()
  await expect(other.getByLabel('Segment notes').first()).toHaveValue('Slowly')
  await expect(other.getByLabel('Song')).toHaveValue('')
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
  await expect(other.getByText('Only on this device', { exact: true })).toBeVisible()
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
  await expect(version(page, 'Your version on this device')).toContainText('Left behind')
  await keep(page, 'The version in Google Drive')
  await expect(title(page)).toHaveValue('Typed offline')
  expect(ana.names()).toEqual(['Typed offline.breakdown'])

  // Edits that exist nowhere but in this tab are not taken from it.
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('Full', 'QuotaExceededError') } })
  const allowSaves = await refuseSaves(page)
  await rename(page, 'Only here')
  await expect(page.getByText('Only in this tab', { exact: true })).toBeVisible()
  await other.getByRole('button', { name: 'Edit Breakdown' }).click()
  await expect(other.getByText('Another tab has edits that could not be stored. Save or discard them there, then try again.')).toBeVisible()
  await expect(title(page)).toHaveValue('Only here')
  await allowSaves()
  await expectSynced(page)
  expect((await ana.saved('routine')).title).toBe('Only here')
})

test.describe('with a tab that is silent', () => {
  test.use({ timings: { saveHere: 10, saveInDrive: 10, saveAgain: 50, checkDrive: 100, silentTab: 100 } })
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
