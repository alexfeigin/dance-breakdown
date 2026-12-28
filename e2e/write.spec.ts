import { makeBreakdown, makePattern } from '../src/lib/seed'
import {
  anotherTab, choose, downloadFrom, expect, expectPatterns, expectSaved, openWith, pattern, pendingKey,
  readDownload, seedStorage, test, tile,
} from './fixtures'

test('a first Breakdown is written offline and is there after a reload', async ({ page, context }) => {
  await page.goto('')
  await expect(page.getByText('No Local Breakdowns yet.')).toBeVisible()
  await context.setOffline(true)

  await page.getByRole('button', { name: 'Create on this browser' }).click()
  await page.getByLabel('Breakdown title').fill('Offline practice')
  await page.getByLabel('Song').fill('Chris Stapleton – Tennessee Whiskey')
  await page.getByLabel('Tempo (BPM)').fill('96')
  await page.getByRole('button', { name: '+ Add description' }).click()
  await page.getByLabel('Breakdown description').fill('for Tuesday.')
  await choose(page, '+ Add pattern', 'Blank pattern')
  await page.getByRole('combobox', { name: 'Pattern 1 name' }).fill('Anchor')
  const anchor = await pattern(page, 'Anchor')
  await anchor.getByRole('button', { name: '+ Notes' }).click()
  await anchor.getByLabel('Pattern notes').fill('stay heavy')
  await anchor.getByRole('button', { name: '+ Leader remarks' }).click()
  await anchor.getByLabel('Leaders').fill('wait')
  await anchor.getByRole('button', { name: '+ Follower remarks' }).click()
  await anchor.getByLabel('Followers').fill('settle')
  await anchor.getByLabel('Followers').blur()
  await expectSaved(page)

  await context.setOffline(false)
  await page.reload()
  await expect(page).toHaveURL(/#\/breakdown\/Offline_practice$/)
  await expect(page.getByLabel('Song')).toHaveValue('Chris Stapleton – Tennessee Whiskey')
  await expect(page.getByLabel('Tempo (BPM)')).toHaveValue('96')
  await expect(page.getByLabel('Breakdown description')).toHaveValue('For Tuesday.')
  await expectPatterns(page, ['Anchor'])
  await expect(page.getByLabel('Pattern notes')).toHaveValue('Stay heavy')
  await expect(page.getByLabel('Leaders')).toHaveValue('Wait')
  await expect(page.getByLabel('Followers')).toHaveValue('Settle')
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await expect(tile(page, 'Offline practice')).toBeVisible()
})

test('patterns are added, reordered, deleted and brought back', async ({ page }) => {
  await openWith(page, [makeBreakdown({ title: 'Routine', patterns: ['Starter step', 'Whip', 'Anchor'].map(title => makePattern({ title })) })], '#/breakdown/Routine')

  await choose(await pattern(page, 'Anchor'), 'Pattern actions', 'Move up')
  await expectPatterns(page, ['Starter step', 'Anchor', 'Whip'])
  await choose(await pattern(page, 'Starter step'), 'Pattern actions', 'Move down')
  await expectPatterns(page, ['Anchor', 'Starter step', 'Whip'])
  await (await pattern(page, 'Whip')).getByTitle('Drag to reorder').dragTo((await pattern(page, 'Anchor')).getByTitle('Drag to reorder'))
  await expectPatterns(page, ['Whip', 'Anchor', 'Starter step'])

  await choose(await pattern(page, 'Whip'), 'Pattern actions', 'Duplicate pattern')
  await choose(await pattern(page, 'Anchor'), 'Pattern actions', 'Insert blank below')
  await expectPatterns(page, ['Whip', 'Whip', 'Anchor', 'New pattern', 'Starter step'])
  await page.keyboard.type('Sugar push')
  await page.keyboard.press('Enter')
  await page.getByRole('button', { name: '+ Add pattern at end' }).click()
  await page.keyboard.type('Free spin')
  await expectPatterns(page, ['Whip', 'Whip', 'Anchor', 'Sugar push', 'Starter step', 'Free spin'])

  await choose(await pattern(page, 'Anchor'), 'Pattern actions', 'Delete pattern')
  await expectPatterns(page, ['Whip', 'Whip', 'Sugar push', 'Starter step', 'Free spin'])
  await page.getByRole('button', { name: 'Undo removal' }).click()
  await expectSaved(page)
  await page.reload()
  await expectPatterns(page, ['Whip', 'Whip', 'Anchor', 'Sugar push', 'Starter step', 'Free spin'])
})

test('an edit made right before the tab closes is there next time', async ({ page }) => {
  await openWith(page, [makeBreakdown({ title: 'Practice' })], '#/breakdown/Practice')
  // The database never answers this tab again, as when the browser closes in the middle of a save.
  await page.evaluate(() => { IDBObjectStore.prototype.getAll = () => new EventTarget() as never })
  await page.getByLabel('Breakdown title').fill('Last words')
  await expect(page.getByRole('banner').getByRole('status')).toHaveText('Saving…')
  await page.close({ runBeforeUnload: false })

  const reopened = await anotherTab(page)
  await expect(tile(reopened, 'Last words')).toBeVisible()
})

/** As saved before songs, tempo and readable addresses existed. */
const oldBreakdown = {
  id: 'old-1', title: 'Footwork', description: 'Saved by an early version.', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
  video: { kind: 'local', fileName: 'lesson.mp4' },
  patterns: [
    { id: 's1', title: 'Starter step', notes: 'One-foot crawl.', leaders: 'Lead the crawl.', followers: 'Free leg stays active.', timestamp: 6 },
    { id: 's2', title: 'my own name', notes: 'Delayed 1.', leaders: '', followers: 'Quiet on 4.', timestamp: 8.75 },
  ],
}

test('data and links saved by an older version still open', async ({ page }) => {
  const newer = { ...oldBreakdown, title: 'Footwork (edited)' }
  await seedStorage(page, {
    plans: [oldBreakdown, { ...oldBreakdown, id: 'old-2', title: 'Turns' }],
    library: [{ id: 'l1', name: 'Footwork drill', notes: 'Entries used to carry notes.' }],
    local: { [pendingKey]: JSON.stringify({ plans: [newer], library: [{ id: 'l1', name: 'Footwork drill' }] }) },
  })
  await page.goto('#/plan/old-1')

  await expect(page).toHaveURL(/#\/breakdown\/Footwork_edited$/)
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Footwork (edited)')
  await expectPatterns(page, ['Starter step', 'my own name'])
  await expect(page.getByRole('button', { name: '00:08.75' })).toBeVisible()
  await expect(page.getByLabel('Followers').last()).toHaveValue('Quiet on 4.')
  await expect(page.getByText('This Breakdown uses lesson.mp4.')).toBeVisible()
  await page.goto('#/library')
  await expect(page.getByLabel('Pattern name', { exact: true })).toHaveValue('Footwork drill')
  await page.goto('#/breakdown/old-1')
  await expect(page).toHaveURL(/#\/breakdown\/Footwork_edited$/)
  await page.goto('#/')
  await expect(tile(page, 'Turns')).toBeVisible()
})

test('damaged unsaved edits can be downloaded, then discarded to reach the saved ones', async ({ page }) => {
  await seedStorage(page, { plans: [oldBreakdown], library: [], local: { [pendingKey]: '{"plans": [{"id": "trunc' } })
  await page.goto('')

  await expect(page.getByRole('heading', { name: 'Couldn’t read your local data' })).toBeVisible()
  const download = await downloadFrom(page, () => page.getByRole('button', { name: 'Download pending save' }).click())
  expect(await readDownload(download)).toBe('{"plans": [{"id": "trunc')
  for (const answer of ['Cancel', 'Discard and reload']) {
    await page.getByRole('button', { name: 'Discard damaged save and reload' }).click()
    await page.getByRole('dialog').getByRole('button', { name: answer }).click()
    if (answer === 'Cancel') await page.reload()
  }
  await expect(tile(page, 'Footwork')).toBeVisible()
})

test('a deleted Breakdown comes back with Undo or from the trash', async ({ page }) => {
  const breakdown = makeBreakdown({ title: 'Turn', folder: ['Lessons'], patterns: [makePattern({ title: 'Whip' })] })
  await openWith(page, [breakdown, makeBreakdown({ title: 'Keep' }), makeBreakdown({ title: 'Drop' })])
  const undo = page.getByRole('button', { name: 'Undo' })
  await tile(page, 'Drop').getByRole('link').click()
  await choose(page, 'More', 'Delete Breakdown')
  await expect(page.getByRole('status').getByText('“Drop” moved to trash.')).toBeAttached()
  await expect(tile(page, 'Drop')).toHaveCount(0)
  await undo.click()
  await expect(tile(page, 'Drop')).toBeVisible()
  await expect(undo).toHaveCount(0)

  // A folder goes with everything in it.
  await choose(tile(page, 'Drop'), 'Actions for Drop', 'Delete')
  await choose(page, 'Actions for Lessons', 'Delete')
  await expect(page.getByRole('status').getByText('“Lessons” and everything in it moved to trash.')).toBeAttached()
  await expectSaved(page)
  await page.reload()
  await expect(tile(page, 'Keep')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Lessons', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Trash' }).click()
  await page.getByRole('button', { name: 'Restore Lessons' }).click()
  await expect(page.getByRole('button', { name: 'Restore Lessons' })).toHaveCount(0)

  // Only what is in the trash can be deleted forever, and only after a yes.
  const question = page.getByRole('dialog', { name: 'Delete forever?' })
  const row = page.getByRole('button', { name: 'Restore Drop' })
  await page.getByRole('button', { name: 'Delete Drop forever' }).click()
  await expect(question).toContainText('“Drop”')
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: 'Delete Drop forever' }).click()
  await question.getByRole('button', { name: 'Delete forever' }).click()
  await expect(row).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Nothing in the trash.')).toBeVisible()
  await page.goto('#/breakdown/Turn')
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Turn')
  await expectPatterns(page, ['Whip'])
})
