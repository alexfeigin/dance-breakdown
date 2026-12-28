import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDocumentCache } from '../../composables/documentCache'
import { useDriveSync } from '../../composables/driveSync'
import { discoverWorkspace } from '../drive'
import { openDocument, readDocument, saveEdits } from '../driveDocuments'
import { makeBreakdown, makeSegment } from '../seed'
import type { Breakdown } from '../types'
import { FakeDrive } from './fakeDrive'
import { save } from './work'
import { fakeStorage } from './fakeKv'

let entries: Map<string, string>
beforeEach(() => {
  vi.useFakeTimers()
  entries = fakeStorage().items
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const forever = new AbortController().signal
const drafts = () => [...entries.values()].map(text => JSON.parse(text))

/** A draft with a missing Video, whose original was changed on a phone meanwhile. */
async function conflicted() {
  const drive = new FakeDrive('owner')
  const folders = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, forever)
  const { file } = await save({ drive, signal: forever, ...folders }, makeBreakdown({
    title: 'Lesson', song: 'Song', bpm: 90, video: { kind: 'drive', id: 'missing-clip', resourceKey: 'key' },
    patterns: [makeSegment({ title: 'A', timestamp: 1 }), makeSegment({ title: 'B' })],
  }), undefined, forever)
  async function open() {
    const workspace = { drive, signal: forever, ...folders }
    const sync = useDriveSync(vi.fn())
    sync.start({ ...workspace, documents: createDocumentCache(workspace) }, forever, structuredClone(await openDocument(drive, file, forever)))
    await nextTick()
    return sync
  }
  const text = async (id: string) => readDocument(await drive.contents.get(id)!.text())
  const phone = await text(file.id)
  phone.patterns[0].notes = 'From the phone'
  const editor = await open()
  editor.breakdown.value!.patterns[1].notes = 'From the laptop'
  await nextTick()
  const draft: Breakdown = JSON.parse(JSON.stringify(editor.breakdown.value))
  await saveEdits(drive, file, phone, forever)
  await editor.refresh()
  expect(editor.conflict.value).toBe(true)
  const original = structuredClone([file, phone, [...drive.grants]])
  const upload = vi.spyOn(drive, 'upload')
  const copies = () => drive.files.filter(item => item.parents?.includes(folders.breakdowns.id) && item.id !== file.id)
  async function expectKept(expected: Breakdown) {
    expect(copies()).toHaveLength(1)
    const copy = await text(copies()[0].id)
    expect({ ...copy, id: '', title: '', patterns: copy.patterns.map(item => ({ ...item, id: '' })) })
      .toEqual({ ...expected, id: '', title: '', patterns: expected.patterns.map(item => ({ ...item, id: '' })) })
    expect(copy.title).toBe('Lesson (conflicting copy)')
    expect(new Set([draft, copy].flatMap(item => [item.id, ...item.patterns.map(segment => segment.id)])).size).toBe(4 + expected.patterns.length)
    expect(copies()[0]).toMatchObject({ shared: false, name: 'Lesson (conflicting copy).breakdown' })
    expect([file, await text(file.id), [...drive.grants]]).toEqual(original)
    expect(entries.size).toBe(0)
  }
  /** Drive accepts the next upload, but the answer never arrives. */
  const loseResponse = () => upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new Error('Lost response')
  })
  return { drive, open, editor, draft, upload, copies, expectKept, loseResponse, text }
}

it('a retried Keep both finishes the same private copy', async () => {
  const { editor, open, loseResponse, expectKept, draft, upload } = await conflicted()
  loseResponse()
  // Without a note of the copy, a reload would make a second one. So nothing is sent.
  vi.mocked(localStorage.setItem).mockImplementationOnce(() => { throw Error('Quota') })
  await editor.keepBoth(forever)
  expect(upload).not.toHaveBeenCalled()
  expect(editor.failure.value).toContain('Browser storage is full')
  expect(await editor.keepBoth(forever)).toBeUndefined()
  expect(editor.failure.value).toContain('Your draft is kept.')
  editor.breakdown.value!.patterns.push(makeSegment({ title: 'C' }))
  await nextTick()
  editor.stop()
  const reloaded = await open()
  expect(reloaded.conflict.value).toBe(true)
  expect(await reloaded.keepBoth(forever)).toBeTruthy()
  await expectKept({ ...draft, updatedAt: expect.any(Number) as never, patterns: [...draft.patterns, makeSegment({ title: 'C' })] })

  // A copy that others can see by now gets no newer edits. They go to a new one.
  const second = await conflicted()
  const { copies, drive, text } = second
  second.loseResponse()
  await second.editor.keepBoth(forever)
  const copy = copies()[0]
  second.editor.breakdown.value!.description = 'Private update'
  await nextTick()
  second.upload.mockClear()
  const metadata = drive.metadata.bind(drive)
  let reads = 0
  vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
    if (ref.id === copy.id && ++reads === 2) copy.shared = true
    return structuredClone(await metadata(ref))
  })
  await second.editor.keepBoth(forever)
  expect(second.upload).not.toHaveBeenCalled()
  expect((await text(copy.id)).description).toBe('')
  expect(second.editor.failure.value).toContain('is now shared')
  expect(drafts()[0].plans[0].description).toBe('Private update')
  await second.editor.keepBoth(forever)
  expect(copies()).toHaveLength(2)
  expect((await text(copies()[1].id)).description).toBe('Private update')
  expect(copies()[1].shared).toBe(false)
})
