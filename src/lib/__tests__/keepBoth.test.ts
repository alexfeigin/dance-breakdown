import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDocumentCache } from '../../composables/documentCache'
import { useDriveSync } from '../../composables/driveSync'
import { discoverWorkspace } from '../drive'
import { openDocument, readDocument, saveEdits, saveLocal } from '../driveDocuments'
import { makeBreakdown, makePattern } from '../seed'
import type { Breakdown } from '../types'
import { FakeDrive } from './fakeDrive'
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
  const { file } = await saveLocal({ drive, signal: forever, ...folders }, makeBreakdown({
    title: 'Lesson', song: 'Song', bpm: 90, video: { kind: 'drive', id: 'missing-clip', resourceKey: 'key' },
    patterns: [makePattern({ title: 'A', timestamp: 1 }), makePattern({ title: 'B' })],
  }), undefined, forever, vi.fn())
  async function open(signal = forever, account = 'owner') {
    const workspace = { drive, signal, ...folders, account: { permissionId: account } }
    const onRemoteChange = vi.fn()
    const sync = useDriveSync(onRemoteChange)
    sync.start({ ...workspace, documents: createDocumentCache(workspace) }, signal, structuredClone(await openDocument(drive, file, signal)))
    await nextTick()
    return Object.assign(sync, { onRemoteChange })
  }
  const text = async (id: string) => readDocument(await drive.contents.get(id)!.text())
  const phone = await text(file.id)
  phone.patterns[0].notes = 'From the phone'
  const editor = await open()
  editor.plan.value!.patterns[1].notes = 'From the laptop'
  await nextTick()
  const draft: Breakdown = JSON.parse(JSON.stringify(editor.plan.value))
  await saveEdits(drive, file, phone, forever)
  await editor.refresh()
  expect(editor.conflict.value).toBe(true)
  const original = structuredClone([file, phone, [...drive.grants]])
  const upload = vi.spyOn(drive, 'upload')
  const copies = () => drive.files.filter(item => item.parents?.includes(folders.breakdowns.id) && item.id !== file.id)
  async function expectKept(expected = draft) {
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
  return { drive, file, folders, open, editor, draft, upload, copies, expectKept, loseResponse, text }
}

it('saves the draft as a private document and leaves the original alone', async () => {
  const { editor, expectKept, copies } = await conflicted()
  const result = await editor.keepBoth(forever)
  expect(result!.file.id).toBe(copies()[0].id)
  await expectKept()
  expect(editor.conflict.value || editor.dirty.value || editor.saving.value).toBe(false)
  expect(editor.failure.value).toBe('')
  expect(editor.plan.value!.patterns[0].notes).toBe('From the phone')
  expect(editor.onRemoteChange).toHaveBeenCalledOnce()
  // Editing goes on in the original.
  editor.plan.value!.description = 'More'
  await nextTick()
  await editor.save()
  expect(editor.failure.value).toBe('')
  expect(copies()).toHaveLength(1)
})

it.each(['at once', 'after a reload'])('a lost response keeps the draft, and a retry %s finds the same document', async when => {
  const { editor, open, loseResponse, upload, expectKept } = await conflicted()
  loseResponse()
  expect(await editor.keepBoth(forever)).toBeUndefined()
  expect(editor.failure.value).toContain('Your draft is kept.')
  expect(drafts()).toHaveLength(1)
  const next = when === 'at once' ? editor : await open()
  if (next !== editor) editor.stop()
  expect(next.conflict.value).toBe(true)
  expect(await next.keepBoth(forever)).toBeTruthy()
  expect(upload).toHaveBeenCalledTimes(1)
  await expectKept()
})

it('edits made after a lost response are added to the document that landed', async () => {
  const { editor, loseResponse, expectKept, draft } = await conflicted()
  loseResponse()
  await editor.keepBoth(forever)
  editor.plan.value!.patterns.push(makePattern({ title: 'C' }))
  await nextTick()
  // The attempt is still stored with the newer draft.
  expect(drafts()[0].copy.hashes).toHaveLength(1)
  await editor.keepBoth(forever)
  await expectKept({ ...draft, updatedAt: expect.any(Number) as never, patterns: [...draft.patterns, { ...makePattern({ title: 'C' }) }] })
})

it('never sends newer edits to a copy that is shared while the retry checks it', async () => {
  const { editor, loseResponse, copies, drive, text, upload } = await conflicted()
  loseResponse()
  await editor.keepBoth(forever)
  const copy = copies()[0]
  editor.plan.value!.description = 'Private update'
  await nextTick()
  upload.mockClear()
  const metadata = drive.metadata.bind(drive)
  let reads = 0
  vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
    if (ref.id === copy.id && ++reads === 2) copy.shared = true
    return structuredClone(await metadata(ref))
  })
  await editor.keepBoth(forever)
  expect(upload).not.toHaveBeenCalled()
  expect((await text(copy.id)).description).toBe('')
  expect(editor.failure.value).toContain('It is now shared.')
  expect(drafts()[0].plans[0].description).toBe('Private update')
  await editor.keepBoth(forever)
  expect(copies()).toHaveLength(2)
  expect((await text(copies()[1].id)).description).toBe('Private update')
  expect(copies()[1].shared).toBe(false)
})

it('sends nothing until the reservation is stored, so a reload cannot make a second copy', async () => {
  const { editor, open, loseResponse, upload, expectKept, copies } = await conflicted()
  loseResponse()
  vi.mocked(localStorage.setItem).mockImplementationOnce(() => { throw Error('Quota') })
  await editor.keepBoth(forever)
  expect(upload).not.toHaveBeenCalled()
  expect(copies()).toEqual([])
  expect(editor.failure.value).toBe('Browser storage is full, so this could not start safely. Free some space, then choose Keep both again. Your draft is kept.')
  expect(editor.conflict.value && editor.dirty.value && editor.durable.value).toBe(true)
  expect(drafts()).toHaveLength(1)
  await editor.keepBoth(forever)
  editor.stop()
  await (await open()).keepBoth(forever)
  await expectKept()
})

it('edits made during the upload are in the new document before the draft goes', async () => {
  const { editor, upload, drive, text, copies } = await conflicted()
  upload.mockImplementationOnce(async (...args) => {
    editor.plan.value!.description = 'Typed meanwhile'
    await nextTick()
    return FakeDrive.prototype.upload.call(drive, ...args)
  })
  await editor.keepBoth(forever)
  expect(copies()).toHaveLength(1)
  expect((await text(copies()[0].id)).description).toBe('Typed meanwhile')
  expect(entries.size).toBe(0)
})

it.each(['Cancel', 'Disconnect'])('%s keeps the draft, and a retry makes one document', async how => {
  const { open, editor, upload, drive, expectKept, copies } = await conflicted()
  editor.stop()
  const grant = new AbortController()
  const cancel = new AbortController()
  const sync = await open(grant.signal)
  upload.mockImplementationOnce(async (...args) => {
    (how === 'Cancel' ? cancel : grant).abort()
    return FakeDrive.prototype.upload.call(drive, ...args)
  })
  expect(await sync.keepBoth(cancel.signal)).toBeUndefined()
  expect(copies()).toEqual([])
  expect(drafts()).toHaveLength(1)
  if (how === 'Cancel') expect(sync.failure.value).toBe('Stopped. Your draft is kept. Keep both again to finish the same copy.')
  const other = await open(forever, 'someone else')
  expect(other.dirty.value).toBe(false)
  expect(await other.keepBoth(forever)).toBeUndefined()
  await (await open()).keepBoth(forever)
  await expectKept()
})

it('refuses when Drive forbids copying, and fails safely in a shared folder or without space', async () => {
  const { editor, drive, file, folders, copies } = await conflicted()
  file.capabilities!.canCopy = false
  await editor.keepBoth(forever)
  expect(editor.failure.value).toContain('doesn’t allow you to copy this Breakdown')
  file.capabilities!.canCopy = true
  folders.breakdowns.shared = true
  await editor.keepBoth(forever)
  expect(editor.failure.value).toContain('private, owned Drive workspace')
  folders.breakdowns.shared = false
  drive.writable = false
  await editor.keepBoth(forever)
  expect(editor.failure.value).toContain('Quota')
  expect(copies()).toEqual([])
  expect(editor.conflict.value && editor.dirty.value).toBe(true)
  expect(drafts()).toHaveLength(1)
})

it('names an earlier copy that was changed or shared, then makes a new one', async () => {
  const { editor, loseResponse, copies } = await conflicted()
  loseResponse()
  await editor.keepBoth(forever)
  copies()[0].shared = true
  await editor.keepBoth(forever)
  expect(editor.failure.value).toContain('An earlier copy did reach your Drive as “Lesson (conflicting copy).breakdown”. It is now shared.')
  expect(drafts()).toHaveLength(1)
  expect(copies()).toHaveLength(1)
  await editor.keepBoth(forever)
  expect(copies().map(item => item.shared)).toEqual([true, false])
  expect(entries.size).toBe(0)
})

it.each(['discarded', 'found in Drive after all'])('a draft that was %s takes its unfinished copy along, so a later conflict makes its own', async how => {
  const { editor, loseResponse, copies, drive, file, text } = await conflicted()
  loseResponse()
  await editor.keepBoth(forever)
  const [first] = copies()
  const before = await text(first.id)
  if (how === 'discarded') await editor.resolveDraft('discard', async () => true)
  else {
    // The fake returns its own file object. Replace it, so what the editor read stays as it was.
    drive.files.splice(drive.files.indexOf(file), 1, structuredClone(file))
    await saveEdits(drive, file, JSON.parse(JSON.stringify(editor.plan.value)), forever)
    await editor.refresh()
  }
  expect(editor.dirty.value).toBe(false)
  editor.plan.value!.description = 'new session'
  await nextTick()
  expect(drafts()[0].copy).toBeUndefined()
  await saveEdits(drive, file, { ...await text(file.id), description: 'Phone again' }, forever)
  await editor.refresh()
  expect(editor.conflict.value).toBe(true)
  expect(await editor.keepBoth(forever)).toBeTruthy()
  expect(await text(first.id)).toEqual(before)
  expect(copies()).toHaveLength(2)
  expect((await text(copies()[1].id)).description).toBe('new session')
})

it('an unfinished copy ends with the draft that reached Drive, even if that is only noticed later', async () => {
  const { editor, loseResponse, copies, drive, file, text, upload } = await conflicted()
  loseResponse()
  await editor.keepBoth(forever)
  const [first] = copies()
  const before = await text(first.id)
  // The fake returns its own file object. Replace it, so what the editor read stays as it was.
  drive.files.splice(drive.files.indexOf(file), 1, structuredClone(file))
  upload.mockImplementationOnce(async (...args) => {
    editor.plan.value!.description = 'typed meanwhile'
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new Error('Lost response')
  })
  await editor.resolveDraft('overwrite', async () => true)
  await editor.refresh()
  expect(editor.dirty.value && !editor.conflict.value).toBe(true)
  expect(drafts()[0].copy).toBeUndefined()
  await saveEdits(drive, file, { ...await text(file.id), description: 'Phone again' }, forever)
  await editor.refresh()
  expect(editor.conflict.value).toBe(true)
  expect(await editor.keepBoth(forever)).toBeTruthy()
  expect(await text(first.id)).toEqual(before)
  expect(copies()).toHaveLength(2)
})

it('replacing the Drive copy instead forgets the unfinished copy', async () => {
  const { editor, loseResponse } = await conflicted()
  loseResponse()
  await editor.keepBoth(forever)
  editor.plan.value!.description = 'x'
  await nextTick()
  const write = editor.resolveDraft('overwrite', async () => true)
  await write
  editor.plan.value!.description = 'y'
  await nextTick()
  expect(drafts()[0].copy).toBeUndefined()
})
