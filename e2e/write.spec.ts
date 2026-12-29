import { makeBreakdown, makeSegment } from '../src/lib/breakdown/seed'
import type { Breakdown, Move } from '../src/lib/breakdown/types'
import { driveDocument, driveDraft, driveWork, recordsPendingSave, sentDocument, storedRecords } from '../src/lib/migration/__tests__/oldFormats'
import { connect, expectSynced, person, useDrive } from './fakeGoogle'
import {
  anotherTab, choose, downloadFrom, dismissAll, driveKeyPrefix, place, expect, expectSegments, expectSaved, openWith, segment, pendingKey,
  openFolder, readDownload, seedStorage, test, tile, message, undo, storedVersions,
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
  await choose(page, '+ Add Segment', 'Blank Segment')
  await page.getByRole('combobox', { name: 'Segment 1 name' }).fill('Anchor')
  const anchor = await segment(page, 'Anchor')
  await anchor.getByRole('button', { name: '+ Notes' }).click()
  await anchor.getByLabel('Segment notes').fill('stay heavy')
  await anchor.getByRole('button', { name: '+ Leader remarks' }).click()
  await anchor.getByLabel('Leaders').fill('wait')
  await dismissAll(page)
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
  await expectSegments(page, ['Anchor'])
  await expect(page.getByLabel('Segment notes')).toHaveValue('Stay heavy')
  await expect(page.getByLabel('Leaders')).toHaveValue('Wait')
  await expect(page.getByLabel('Followers')).toHaveValue('Settle')
  await page.getByRole('link', { name: 'Breakdowns', exact: true }).click()
  await expect(tile(page, 'Offline practice')).toBeVisible()
})

test('Segments are added, reordered, deleted and brought back', async ({ page }) => {
  await openWith(page, [makeBreakdown({ title: 'Routine', patterns: [
    makeSegment({ title: 'Starter step' }), makeSegment({ title: 'Whip' }),
    makeSegment({ title: 'Anchor', timestamp: 12 }),
  ] })], '#/breakdown/Routine')

  await choose(await segment(page, 'Anchor'), 'Segment actions', 'Move up')
  await expectSegments(page, ['Starter step', 'Anchor', 'Whip'])
  await choose(await segment(page, 'Starter step'), 'Segment actions', 'Move down')
  await expectSegments(page, ['Anchor', 'Starter step', 'Whip'])
  await (await segment(page, 'Whip')).getByTitle('Drag to reorder').dragTo((await segment(page, 'Anchor')).getByTitle('Drag to reorder'))
  await expectSegments(page, ['Whip', 'Anchor', 'Starter step'])

  await choose(await segment(page, 'Whip'), 'Segment actions', 'Duplicate Segment')
  await choose(await segment(page, 'Anchor'), 'Segment actions', 'Insert blank below')
  await expectSegments(page, ['Whip', 'Whip', 'Anchor', 'New Segment', 'Starter step'])
  await page.keyboard.type('Sugar push')
  await page.keyboard.press('Enter')
  await dismissAll(page)
  await page.getByRole('button', { name: '+ Add Segment at end' }).click()
  await page.keyboard.type('Free spin')
  await expectSegments(page, ['Whip', 'Whip', 'Anchor', 'Sugar push', 'Starter step', 'Free spin'])

  let anchor = await segment(page, 'Anchor')
  const remarks = [['+ Notes', 'Segment notes', 'Stay heavy'], ['+ Leader remarks', 'Leaders', 'Wait'], ['+ Follower remarks', 'Followers', 'Settle']]
  await dismissAll(page)
  for (const [add, field, text] of remarks) {
    await anchor.getByRole('button', { name: add }).click()
    await anchor.getByLabel(field).fill(text)
  }
  await choose(anchor, 'Segment actions', 'Delete Segment')
  await expectSegments(page, ['Whip', 'Whip', 'Sugar push', 'Starter step', 'Free spin'])
  await page.getByRole('button', { name: 'Undo removal' }).click()
  await expectSaved(page)
  await page.reload()
  await expectSegments(page, ['Whip', 'Whip', 'Anchor', 'Sugar push', 'Starter step', 'Free spin'])
  anchor = await segment(page, 'Anchor')
  for (const [, field, text] of remarks) await expect(anchor.getByLabel(field)).toHaveValue(text)
  await expect(anchor.getByRole('button', { name: '00:12.00' })).toBeVisible()
})

test('an edit made right before the tab closes is there next time', async ({ page }) => {
  await openWith(page, [makeBreakdown({ title: 'Practice' })], '#/breakdown/Practice')
  // The database never answers this tab again, as when the browser closes in the middle of a save.
  await page.evaluate(() => { IDBObjectStore.prototype.getAll = () => new EventTarget() as never })
  await page.getByLabel('Breakdown title').fill('Last words')
  await expect(page.getByText('Saving…', { exact: true })).toBeVisible()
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
  const ana = person('ana')
  // Saves to Drive as version 7c296eb stored them: one whose answer was lost, and two that were stopped, one of them only in a note.
  const sentText = sentDocument.text.replace('"slug":null', '"slug":"Sent"')
  const sent: Breakdown = JSON.parse(sentText).plans[0]
  const [stopped, noted] = ['Stopped', 'Noted'].map(title => makeBreakdown({ title, slug: title }))
  const { sha256Checksum: sentHash } = await ana.putDocument('sent', 'Sent.breakdown', sentText)
  const at = Date.now()
  const saving = ({ id, title }: Breakdown, going: boolean) => ['work:' + JSON.stringify(['ana', 'save', id]),
    { kind: 'save', account: 'ana', of: id, going, at, title, destination: { path: [], found: [ana.breakdowns], missing: [] }, sentTitle: title }] as const
  const moveKey = 'work:["ana","move","turns"]'
  // A later one had these too: a copy and a Video that were stopped, another move, and what was asked of Drive.
  const work = driveWork(at)
  Object.assign(work['work:["ana","save","sent-b"]'] as object, {
    destination: { path: [], found: [ana.breakdowns], missing: [] }, document: { id: 'sent', hashes: [sentHash] },
  })
  // Records of a later release, which had no versions yet, and the lists it had left in place.
  const { plans: stored, library, ...kv } = storedRecords(at)
  const pending = recordsPendingSave()
  await seedStorage(page, {
    kv,
    plans: [...stored as Breakdown[], oldBreakdown, { ...oldBreakdown, id: 'old-2', title: 'Turns' }, sent, stopped, noted],
    work: { ...work, ...Object.fromEntries([saving(stopped, false), saving(noted, true),
      [moveKey, { kind: 'move', account: 'ana', of: 'turns', name: 'Turns', going: true, at }]]) },
    library: [...library as Move[], { id: 'l1', name: 'Footwork drill', notes: 'Entries used to carry notes.' }],
    local: {
      [pendingKey]: JSON.stringify({ plans: [newer], library: [{ id: 'l1', name: 'Footwork drill' }] }),
      [pending.key]: pending.raw,
      [driveKeyPrefix + 'stopped:' + saving(noted, true)[0]]: String(at),
    },
  })
  const versions = () => storedVersions(page)
  expect(await versions()).toEqual({
    marker: { 'version 1': 1 }, 'old lists': { plans: 7, library: 3 },
    breakdown: { 'no version': 2 }, move: { 'no version': 2 }, folder: { 'no version': 2 }, choice: { 'no version': 1 }, 'choice > record': { 'no version': 1 },
    trash: { 'no version': 2 }, 'trash > breakdown': { 'no version': 2 }, 'trash > folder': { 'no version': 2 },
    'trash > choice': { 'no version': 1 }, 'trash > choice > record': { 'no version': 1 }, 'Pending Save': { 'no version': 2 },
    work: { 'no version': 7 }, claim: { 'no version': 2 },
  })
  await page.goto('#/plan/old-1')

  await expect(page).toHaveURL(/#\/breakdown\/Footwork_edited$/)
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Footwork (edited)')
  await expectSegments(page, ['Starter step', 'my own name'])
  await expect(page.getByRole('button', { name: '00:08.75' })).toBeVisible()
  await expect(page.getByLabel('Followers').last()).toHaveValue('Quiet on 4.')
  await expect(page.getByText('This Breakdown uses lesson.mp4.')).toBeVisible()
  await page.goto('#/library')
  await expect.poll(() => page.getByLabel('Move name', { exact: true }).evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value)))
    .toEqual(['Pivot', 'Slingshot', 'Footwork drill'])
  await page.goto('#/breakdown/old-1')
  await expect(page).toHaveURL(/#\/breakdown\/Footwork_edited$/)
  await page.goto('#/')
  await expect(tile(page, 'Turns')).toBeVisible()
  // The records are where they were: in their folders, waiting for a choice or in the trash. All of it has a version now.
  await expect(tile(page, 'Thrown away')).toHaveCount(0)
  await tile(page, 'Basics').getByRole('link').click()
  await expect((await segment(page, 'Anchor')).getByLabel('Notes')).toHaveValue('Never stored')
  await page.goto('#/')
  await openFolder(place(page, 'On this browser'), 'Lessons')
  await expect(page.getByRole('button', { name: 'Unsaved', exact: true })).toBeVisible()
  await expect(tile(page, 'Turn')).toContainText('Two versions')
  await openFolder(place(page, 'On this browser'), 'Up to On this browser')
  await page.getByRole('link', { name: 'Trash' }).click()
  await expect(page.getByRole('button', { name: 'Restore Thrown away' })).toBeVisible()
  await page.getByRole('button', { name: 'Restore Archive' }).click()
  await expect(page.getByRole('button', { name: 'Restore Archive' })).toHaveCount(0)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Restore Thrown away' })).toBeVisible()
  expect(await versions()).toMatchObject({
    marker: { 'version 1': 1 }, 'old lists': { plans: 7, library: 3 },
    breakdown: { 'version 1': 8 }, move: { 'version 1': 3 }, folder: { 'version 1': 5 }, choice: { 'version 1': 2 }, 'choice > record': { 'version 1': 2 },
    trash: { 'version 1': 1 }, 'trash > breakdown': { 'version 1': 1 },
  })
  await page.goto('#/')

  // Edits that never reached Drive, as earlier versions stored them. One was being saved with Keep both.
  await useDrive(page, ana)
  await ana.putDocument('routine', 'Routine.breakdown', driveDocument.text)
  const old = driveDraft('never arrived')
  await page.evaluate(([key, value]) => localStorage.setItem(key, value),
    [old.key + ':1', JSON.stringify({ ...JSON.parse(old.raw), copy: { id: 'copy', hashes: [], ids: {} } })])
  const resent: string[] = []
  page.on('request', request => { if (request.url().includes('/upload/drive/v3/files/sent')) resent.push(request.method()) })
  await connect(page, ana)
  for (const name of ['Routine', 'Turns']) await expect(message(page, `“${name}” was being moved in Google Drive`)).toBeVisible()
  await expect(message(page, '“Sent” saved to Google Drive.')).toBeVisible()
  await tile(page, 'Routine').getByRole('link').click()
  // The document was upgraded under the draft. That isn't another version, and the draft is still the user's to recover.
  await page.getByRole('dialog').getByRole('button', { name: 'Not now' }).click()
  expect(await ana.bytes('routine')).toBe(driveDocument.text.replace('"schemaVersion":1', '"schemaVersion":2'))
  expect(await versions()).toMatchObject({ draft: { 'version 1': 1 }, 'draft > document': { 'version 2': 1 }, 'Drive document': { 'version 2': 1, 'earlier version, notOpened': 1 } })
  await page.reload()
  await page.getByRole('dialog').getByRole('button', { name: 'Recover' }).click()
  await expectSynced(page)
  const { plans: [edited] } = JSON.parse(old.raw)
  expect(await ana.saved('routine')).toEqual(edited)
  expect(ana.sent).toEqual(['Routine.breakdown', 'Typed before the update.breakdown'])
  // Everything about unfinished work has a version now.
  await expect.poll(versions).toMatchObject({ claim: { 'version 1': 2 } })
  expect((await versions()).work).toEqual({ 'version 1': expect.any(Number) })
  // What had arrived wasn't sent again, not even to the same file, and what was stopped is still only here.
  expect(ana.drive.files.filter(file => file.parents?.includes(ana.breakdowns.id)).map(file => file.id)).toEqual(['sent', 'routine'])
  expect(resent).toEqual([])
  await page.goto('#/')
  for (const title of ['Stopped', 'Noted']) await expect(place(page, 'On this browser').getByRole('listitem').filter({ hasText: title })).toBeVisible()
})

test('damaged unsaved edits can be downloaded, then discarded to reach the saved ones', async ({ page }) => {
  await seedStorage(page, { plans: [oldBreakdown], library: [], local: { [pendingKey]: '{"plans": [{"id": "trunc' } })
  await page.goto('')

  await expect(page.getByRole('heading', { name: 'Couldn’t read your local data' })).toBeVisible()
  const download = await downloadFrom(page, () => page.getByRole('button', { name: 'Download Pending Save' }).click())
  expect(await readDownload(download)).toBe('{"plans": [{"id": "trunc')
  for (const answer of ['Cancel', 'Discard and reload']) {
    await page.getByRole('button', { name: 'Discard damaged save and reload' }).click()
    await page.getByRole('dialog').getByRole('button', { name: answer }).click()
    if (answer === 'Cancel') await page.reload()
  }
  await expect(tile(page, 'Footwork')).toBeVisible()
})

test('a deleted Breakdown comes back with Undo or from the trash', async ({ page }) => {
  const breakdown = makeBreakdown({ title: 'Turn', folder: ['Lessons'], patterns: [makeSegment({ title: 'Whip' })] })
  await openWith(page, [breakdown, makeBreakdown({ title: 'Keep' }), makeBreakdown({ title: 'Drop' })])
  await tile(page, 'Drop').getByRole('link').click()
  await choose(page, 'More', 'Delete Breakdown')
  await expect(tile(page, 'Drop')).toHaveCount(0)
  // Also while a question is open, which takes everything else on the page away.
  await choose(page, 'Backup', 'Reset local data')
  await undo(page, '“Drop” moved to trash.')
  await expect(message(page, 'moved to trash')).toHaveCount(0)
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
  await expect(tile(page, 'Drop')).toBeVisible()

  // A folder goes with everything in it.
  await choose(tile(page, 'Drop'), 'Actions for Drop', 'Delete')
  await choose(page, 'Actions for Lessons', 'Delete')
  await expect(message(page, '“Lessons” and everything in it moved to trash.')).toBeVisible()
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
  // The question stays until it is answered.
  await page.goBack()
  await question.getByRole('button', { name: 'Cancel' }).click()
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: 'Delete Drop forever' }).click()
  await question.getByRole('button', { name: 'Delete forever' }).click()
  await expect(row).toHaveCount(0)
  await page.reload()
  await expect(page.getByText('Nothing in the trash.')).toBeVisible()
  await page.goto('#/breakdown/Turn')
  await expect(page.getByLabel('Breakdown title')).toHaveValue('Turn')
  await expectSegments(page, ['Whip'])
})
