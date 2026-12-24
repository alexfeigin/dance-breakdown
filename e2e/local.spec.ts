import {
  breakIndexedDB, downloadFrom, driveKeyPrefix, expect, importFile, openMenu, pendingKey,
  readDownload, seedStorage, storedItem, test, type LegacyBreakdown,
} from './fixtures'
import type { Page } from '@playwright/test'

const status = (page: Page) => page.locator('header [role="status"]')
const libraryNames = (page: Page) =>
  page.locator('.entry .name').evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))

// Saved by the app before song, tempo, URLs and the Breakdown name existed.
const legacyPlan: LegacyBreakdown = {
  id: 'legacy-plan-1',
  title: 'Footwork Variations',
  description: 'Saved by an early version.',
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  video: { kind: 'local', fileName: 'lesson.mp4' },
  patterns: [
    { id: 's1', title: 'Starter step', notes: 'One-foot crawl.', leaders: 'Lead the crawl.', followers: 'Free leg stays active.', timestamp: 6 },
    { id: 's2', title: 'my own name for this bit', notes: 'Delayed 1.', leaders: '', followers: 'Quiet on 4.', timestamp: 8.75 },
  ],
}
const legacyLibrary = [{ id: 'l1', name: 'Footwork drill', notes: 'Entries used to carry notes.' }]

// A newer copy written on page hide, still waiting for IndexedDB.
const newerPending = JSON.stringify({
  plans: [{ ...legacyPlan, title: 'Footwork Variations (edited)', patterns: [...legacyPlan.patterns, {
    id: 's3', title: 'Free spin', notes: 'Slide into anchor.', leaders: 'Throw a frisbee.', followers: 'Knee up.', timestamp: 17.25,
  }] }],
  library: [...legacyLibrary, { id: 'l2', name: 'Whip with a hitch' }],
})

test('a fresh browser starts empty, keeps working offline and keeps its edits', async ({ page, context }) => {
  await page.goto('')
  await expect(page.getByText('No Local Breakdowns yet.')).toBeVisible()
  await expect(page.locator('.breakdown-card')).toHaveCount(0)

  await context.setOffline(true)
  await page.getByRole('button', { name: 'Create on this browser' }).click()
  await page.getByLabel('Breakdown title').fill('Offline practice')
  await openMenu(page, '+ Add pattern')
  await page.getByRole('button', { name: 'Blank pattern' }).click()
  await page.getByRole('combobox', { name: 'Pattern 1 name' }).fill('Anchor')
  await expect(status(page)).toHaveText('Saved on this browser')

  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await openMenu(page, 'Backup')
  const backup = JSON.parse(await readDownload(await downloadFrom(page, () =>
    page.getByRole('button', { name: 'Export everything (.json)' }).click())))
  expect(backup.plans.map((plan: LegacyBreakdown) => [plan.title, plan.patterns.map(p => p.title)]))
    .toEqual([['Offline practice', ['Anchor']]])

  await context.setOffline(false)
  await page.reload()
  await expect(page.locator('.breakdown-card h2')).toHaveText(['Offline practice'])
})

test('recovers legacy data and a newer pending save through old links, the Move Library and video reselection', async ({ page }) => {
  await seedStorage(page, { plans: [legacyPlan], library: legacyLibrary, local: { [pendingKey]: newerPending } })
  await page.goto('#/plan/legacy-plan-1')

  // The old link resolves and moves to the Breakdown's readable URL.
  await expect(page).toHaveURL(/#\/breakdown\/Footwork_Variations_edited$/)
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Footwork Variations (edited)')
  await expect(page.getByRole('combobox', { name: /^Pattern \d name$/ })).toHaveCount(3)
  await expect(page.getByRole('combobox', { name: 'Pattern 2 name' })).toHaveValue('my own name for this bit')
  await expect(page.locator('.time-chip')).toHaveText(['00:06.00', '00:08.75', '00:17.25'])
  await expect(page.getByText('This Breakdown uses lesson.mp4.')).toBeVisible()

  // Recovery wrote the pending save to IndexedDB, then removed it.
  await expect(status(page)).toHaveText('Saved on this browser')
  expect(await storedItem(page, pendingKey)).toBeNull()

  await page.getByLabel('Re-open video').setInputFiles({ name: 'lesson-take-2.mp4', mimeType: 'video/mp4', buffer: Buffer.from('not a real video') })
  await expect(page.getByText('This Breakdown uses')).toHaveCount(0)

  await page.goto('#/library')
  await expect(page.locator('.entry .name')).toHaveCount(2)
  expect(await libraryNames(page)).toEqual(['Footwork drill', 'Whip with a hitch'])

  // The original id link still works after the URL changed.
  await page.goto('#/breakdown/legacy-plan-1')
  await expect(page).toHaveURL(/#\/breakdown\/Footwork_Variations_edited$/)
  await openMenu(page, 'More')
  const exported = JSON.parse(await readDownload(await downloadFrom(page, () =>
    page.getByRole('button', { name: 'Export Breakdown file (.json)' }).click())))
  const [plan] = exported.plans
  expect(plan.video).toEqual({ kind: 'local', fileName: 'lesson-take-2.mp4' })
  expect(plan.patterns.map(({ title, notes, leaders, followers, timestamp }: LegacySegment) =>
    ({ title, notes, leaders, followers, timestamp }))).toEqual(
    JSON.parse(newerPending).plans[0].patterns.map(({ title, notes, leaders, followers, timestamp }: LegacySegment) =>
      ({ title, notes, leaders, followers, timestamp })))

  await page.reload()
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Footwork Variations (edited)')
  await expect(page.getByText('This Breakdown uses lesson-take-2.mp4.')).toBeVisible()
})

type LegacySegment = LegacyBreakdown['patterns'][number]

test('a damaged pending save can be downloaded raw, then discarded to reach saved data', async ({ page }) => {
  const damaged = '{"plans": [{"id": "trunc'
  await seedStorage(page, { plans: [legacyPlan], library: legacyLibrary, local: { [pendingKey]: damaged } })
  await page.goto('')

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Couldn’t read your local data')
  await expect(page.locator('[role="alert"] p')).toHaveText(['The pending save is damaged. Download the raw text for manual recovery. It can’t be imported as a backup.'])
  await expect(status(page)).toHaveText('Storage unavailable')
  await expect(page.locator('.breakdown-card')).toHaveCount(0)
  expect(await readDownload(await downloadFrom(page, () =>
    page.getByRole('button', { name: 'Download pending save' }).click()))).toBe(damaged)

  await page.getByRole('button', { name: 'Discard damaged save and reload' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Discard and reload' }).click()
  await expect(page.locator('.breakdown-card h2')).toHaveText(['Footwork Variations'])
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await storedItem(page, pendingKey)).toBeNull()
})

test('with IndexedDB failing, a valid pending save stays intact and its backup imports elsewhere', async ({ page, browser, baseURL }) => {
  await breakIndexedDB(page)
  await seedStorage(page, { local: { [pendingKey]: newerPending } })
  await page.goto('')

  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Couldn’t read your local data')
  await expect(page.getByRole('button', { name: 'Download backup' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Discard/ })).toHaveCount(0)
  const backup = await readDownload(await downloadFrom(page, () =>
    page.getByRole('button', { name: 'Download backup' }).click()))
  expect(await storedItem(page, pendingKey)).toBe(newerPending)

  const elsewhere = await browser.newContext({ baseURL })
  try {
    const other = await elsewhere.newPage()
    await other.route(url => !url.href.startsWith(baseURL!), route => route.abort())
    await other.goto('')
    await importFile(other, 'pending-backup.json', backup)
    await expect(other.locator('.breakdown-card h2')).toHaveText(['Footwork Variations (edited)'])
    await other.locator('.breakdown-card a').click()
    await expect(other.getByRole('combobox', { name: 'Pattern 3 name' })).toHaveValue('Free spin')
  } finally {
    await elsewhere.close()
  }
})

test('reset clears local work but keeps Drive folder IDs, and a backup restores it with its folders', async ({ page }) => {
  const driveKey = driveKeyPrefix + 'account-a:root:Dance Breakdown'
  await seedStorage(page, {
    plans: [{ ...legacyPlan, folder: ['Lessons'] }], library: legacyLibrary,
    local: { [driveKey]: 'folder-a', 'wcs-sequence-planner:settings': '{"autoCapitalize":false}' },
  })
  await page.goto('')
  const folder = (name: string) => page.locator('.local .folders').getByRole('button', { name, exact: true })
  await page.locator('.local').getByRole('button', { name: 'New folder' }).click()
  await page.getByLabel('Folder name').fill('Empty')
  await page.keyboard.press('Enter')
  await expect(folder('Empty')).toBeVisible()
  await folder('Lessons').click()
  await expect(page.locator('.breakdown-card h2')).toHaveText(['Footwork Variations'])

  await openMenu(page, 'Backup')
  const backup = await readDownload(await downloadFrom(page, () =>
    page.getByRole('button', { name: 'Export everything (.json)' }).click()))
  await openMenu(page, 'Backup')
  await page.getByRole('button', { name: 'Reset local data' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Reset local data' }).click()

  await expect(page.getByText('No Local Breakdowns yet.')).toBeVisible()
  await expect(page.locator('.breakdown-card')).toHaveCount(0)
  await expect(page.locator('.local .folders')).toHaveCount(0)
  expect(await storedItem(page, driveKey)).toBe('folder-a')
  expect(await storedItem(page, 'wcs-sequence-planner:settings')).toBeNull()
  await page.goto('#/library')
  await expect(page.locator('.entry .name').first()).toBeVisible()
  expect(await libraryNames(page)).not.toContain('Footwork drill')

  await page.goto('')
  await importFile(page, 'backup.json', backup)
  await expect(folder('Empty')).toBeVisible()
  await folder('Lessons').click()
  await expect(page.locator('.breakdown-card h2')).toHaveText(['Footwork Variations'])
  await page.locator('.breakdown-card a').click()
  await expect(page.getByRole('combobox', { name: 'Pattern 2 name' })).toHaveValue('my own name for this bit')
  await expect(page.locator('.time-chip')).toHaveText(['00:06.00', '00:08.75'])
})

test('cancel deletion from the list, then delete in the editor using the app dialog', async ({ page }) => {
  await seedStorage(page, { plans: [legacyPlan], library: legacyLibrary })
  await page.goto('')
  await page.locator('.breakdown-card summary').click()
  await page.getByRole('button', { name: /Delete/ }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete Breakdown?' })
  await expect(dialog).toContainText(legacyPlan.title)
  await expect(dialog.getByText('Cancel')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await page.locator('.card-link').click()
  await openMenu(page, 'More')
  await page.getByText('Delete Breakdown').click()
  await dialog.getByRole('button', { name: 'Delete Breakdown' }).click()
  await expect(page.getByText('No Local Breakdowns yet.')).toBeVisible()
})
