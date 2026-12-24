import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDriveSync } from '../../composables/driveSync'
import { createDocumentCache } from '../../composables/documentCache'
import { discoverWorkspace } from '../drive'
import { beginDocument, newDocument } from '../driveCreate'
import { openDocument, readDocument, saveEdits, saveLocal } from '../driveDocuments'
import { makeBreakdown, makePattern } from '../seed'
import { FakeDrive } from './fakeDrive'

const entries = new Map<string, string>()
beforeEach(() => {
  vi.useFakeTimers()
  entries.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  const drive = new FakeDrive('owner')
  const signal = new AbortController().signal
  const folders = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const workspace = { drive, signal, ...folders }
  const { file } = await saveLocal(workspace, makeBreakdown({
    title: 'Initial', patterns: [makePattern({ title: 'A' }), makePattern({ title: 'B' })],
  }), undefined, signal, vi.fn())
  const upload = vi.spyOn(drive, 'upload')
  async function open(account = 'owner') {
    const sync = useDriveSync(vi.fn())
    const remote = await openDocument(drive, file, signal)
    const target = { ...workspace, account: { permissionId: account }, documents: createDocumentCache(workspace) }
    sync.start(target, signal, structuredClone(remote))
    await nextTick()
    return sync
  }
  const saved = async () => readDocument(await drive.contents.get(file.id)!.text())
  return { drive, file, upload, open, saved }
}

it('serializes edits during a held acknowledgement and refreshes an idle editor without echoing the change', async () => {
  const { open, upload, drive, saved } = await setup()
  const editor = await open()
  const reader = await open()
  await vi.advanceTimersByTimeAsync(5000)
  expect(upload).not.toHaveBeenCalled()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  upload.mockImplementationOnce(async (...args) => {
    await gate
    return FakeDrive.prototype.upload.call(drive, ...args)
  })
  editor.plan.value!.title = 'First'
  await nextTick()
  const first = editor.save()
  editor.plan.value!.patterns.reverse()
  Object.assign(editor.plan.value!.patterns[0], { timestamp: 3, leaders: 'Step', followers: 'Turn' })
  await vi.advanceTimersByTimeAsync(1000)
  expect(editor.saving.value).toBe(true)
  release()
  await first
  expect(upload).toHaveBeenCalledTimes(1)
  expect(editor.dirty.value).toBe(true)
  expect([...entries.values()][0]).toContain('Turn')
  await editor.save()
  expect(entries.size).toBe(0)
  expect((await saved()).patterns[0]).toMatchObject({ title: 'B', timestamp: 3, leaders: 'Step', followers: 'Turn' })
  await reader.refresh()
  await vi.advanceTimersByTimeAsync(5000)
  expect(reader.plan.value).toEqual(await saved())
  expect(reader.dirty.value).toBe(false)
  expect(upload).toHaveBeenCalledTimes(2)
})

it('ignores a read started before a newer save and protects a later tab draft from an old acknowledgement', async () => {
  const { open, drive, upload } = await setup()
  const editor = await open()
  const original = structuredClone(editor.file.value!)
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.spyOn(drive, 'metadata').mockImplementationOnce(async () => { await gate; return original })
  const stale = editor.refresh()
  editor.plan.value!.title = 'New'
  await nextTick()
  await editor.save()
  release()
  await stale
  expect(editor.plan.value!.title).toBe('New')
  expect(editor.dirty.value).toBe(false)
  editor.plan.value!.title = 'Next'
  await nextTick()
  const saving = editor.save()
  const key = [...entries.keys()][0]
  entries.set(key, 'replacement')
  await saving
  expect(upload).toHaveBeenCalledTimes(2)
  expect(entries.get(key)).toBe('replacement')
  expect(editor.warning.value).toContain('Another tab')
  const damaged = await open()
  expect(damaged.editable.value).toBe(false)
  expect(entries.get(key)).toBe('replacement')
})

it('retains failed drafts through a different account, a failed retry and loss of edit rights', async () => {
  const { open, file, upload, drive, saved } = await setup()
  const editor = await open()
  drive.writable = false
  editor.plan.value!.title = 'Recover'
  await nextTick()
  await editor.save()
  expect(editor.failure.value).toContain('Quota')
  editor.stop()
  const other = await open('other')
  await vi.advanceTimersByTimeAsync(2000)
  expect(other.plan.value!.title).toBe('Initial')
  expect(upload).toHaveBeenCalledTimes(1)
  const retry = await open()
  await retry.save()
  expect(retry.dirty.value).toBe(true)
  drive.writable = true
  file.capabilities!.canEdit = false
  await retry.save()
  expect(retry.editable.value).toBe(false)
  expect(entries.size).toBe(1)
  expect(upload).toHaveBeenCalledTimes(2)
  file.capabilities!.canEdit = true
  await retry.refresh()
  await vi.advanceTimersByTimeAsync(701)
  await vi.waitFor(() => expect(retry.dirty.value).toBe(false))
  expect((await saved()).title).toBe('Recover')
  expect(entries.size).toBe(0)
})

it('keeps an offline change across refresh, access loss and a missing file, then retries on reconnect', async () => {
  const { open, file, drive, upload, saved } = await setup()
  const editor = await open()
  const reader = await open()
  reader.plan.value!.title = 'Remote'
  await nextTick()
  await reader.save()
  await editor.refresh()
  editor.plan.value!.title = 'Draft'
  await nextTick()
  await editor.refresh()
  expect(editor.plan.value!.title).toBe('Draft')
  file.capabilities!.canDownload = false
  await editor.refresh()
  expect(editor.file.value).toBeUndefined()
  expect(entries.size).toBe(1)
  file.capabilities!.canDownload = true
  const restored = await open()
  drive.files.splice(drive.files.indexOf(file), 1)
  await restored.save()
  expect(restored.file.value).toBeUndefined()
  expect(upload).toHaveBeenCalledTimes(1)
  expect(entries.size).toBe(1)
  drive.files.push(file)
  const retry = await open()
  drive.writable = false
  await retry.save()
  drive.writable = true
  retry.reconnect()
  await vi.waitFor(() => expect(retry.dirty.value).toBe(false))
  expect((await saved()).title).toBe('Draft')
  expect(entries.size).toBe(0)
})

it('confirms a lost acknowledgement by reading back the saved revision without another upload', async () => {
  const { open, drive, upload } = await setup()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new Error('Lost response')
  })
  editor.plan.value!.title = 'Saved'
  await nextTick()
  await editor.save()
  expect(editor.dirty.value).toBe(true)
  await editor.refresh()
  expect(editor.dirty.value).toBe(false)
  expect(entries.size).toBe(0)
  expect(upload).toHaveBeenCalledTimes(1)
})

it('warns on quota failure and still saves the current revision to Drive', async () => {
  const { open, saved } = await setup()
  const editor = await open()
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Quota') })
  editor.plan.value!.title = 'In memory'
  await nextTick()
  expect(editor.durable.value).toBe(false)
  expect(editor.warning.value).toContain('Keep this tab open')
  await editor.save()
  expect((await saved()).title).toBe('In memory')
  expect(editor.warning.value).toBe('')
})

it('does not route a late save into a reopened document or clear its newer draft', async () => {
  const { open, upload, drive } = await setup()
  const old = await open()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  upload.mockImplementationOnce(async (...args) => {
    const result = await FakeDrive.prototype.upload.call(drive, ...args)
    await gate
    return result
  })
  old.plan.value!.title = 'Earlier'
  await nextTick()
  const saving = old.save()
  await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce())
  old.stop()
  const current = await open()
  current.plan.value!.title = 'Later'
  await nextTick()
  release()
  await saving
  expect(current.plan.value!.title).toBe('Later')
  expect([...entries.values()][0]).toContain('Later')
  expect(current.dirty.value).toBe(true)
})

it('protects phone notes when a laptop reopens an older offline draft', async () => {
  const { open, file, drive, upload, saved } = await setup()
  const laptop = await open()
  drive.writable = false
  laptop.plan.value!.title = 'Laptop title'
  await nextTick()
  await laptop.save()
  laptop.stop()
  drive.writable = true
  const phone = await saved()
  phone.patterns[0].leaders = 'Phone notes'
  await saveEdits(drive, file, phone, new AbortController().signal)
  const reopened = await open()
  await vi.advanceTimersByTimeAsync(1000)
  await vi.waitFor(() => expect(reopened.saving.value).toBe(false))
  expect((await saved()).patterns[0].leaders).toBe('Phone notes')
  expect(upload).toHaveBeenCalledTimes(2)
  expect(reopened.plan.value!.title).toBe('Laptop title')
  expect(reopened.conflict.value).toBe(true)
  reopened.reconnect()
  await reopened.resolveDraft('overwrite', async () => false)
  expect(entries.size).toBe(1)
  expect(upload).toHaveBeenCalledTimes(2)
  await reopened.resolveDraft('overwrite', async () => true)
  expect((await saved()).title).toBe('Laptop title')
  expect(entries.size).toBe(0)
})

it('lets a demoted writer discard and follow the owner again', async () => {
  const { open, file, drive, saved } = await setup()
  const writer = await open()
  writer.plan.value!.title = 'Unsaved'
  await nextTick()
  file.capabilities!.canEdit = false
  await writer.save()
  writer.stop()
  const remote = await saved()
  remote.title = 'Owner update'
  file.capabilities!.canEdit = true
  await saveEdits(drive, file, remote, new AbortController().signal)
  file.capabilities!.canEdit = false
  const reader = await open()
  await reader.refresh()
  await vi.advanceTimersByTimeAsync(10000)
  expect(reader.editable.value).toBe(false)
  expect(reader.dirty.value).toBe(true)
  await reader.resolveDraft('discard', async () => true)
  expect(entries.size).toBe(0)
  expect(reader.dirty.value).toBe(false)
  expect(reader.plan.value!.title).toBe('Owner update')
})

it('checks the draft base again when Drive changes between reopen and retry', async () => {
  const { open, file, drive, saved, upload } = await setup()
  const editor = await open()
  editor.plan.value!.title = 'Draft'
  await nextTick()
  editor.stop()
  const recovered = await open()
  const remote = await saved()
  remote.title = 'Newer'
  await saveEdits(drive, file, remote, new AbortController().signal)
  await recovered.save()
  expect(recovered.conflict.value).toBe(true)
  expect(upload).toHaveBeenCalledTimes(1)
  await recovered.refresh()
  recovered.plan.value!.description = 'More edits'
  await nextTick()
  recovered.stop()
  const again = await open()
  expect(again.conflict.value).toBe(true)
  await again.resolveDraft('discard', async () => true)
  expect(again.plan.value!.title).toBe('Newer')
  expect(entries.size).toBe(0)
})

it('pauses autosave during discard and leaves another tab’s replacement intact', async () => {
  const { open, upload } = await setup()
  const editor = await open()
  editor.plan.value!.title = 'Unsaved'
  await nextTick()
  const key = [...entries.keys()][0]
  await editor.resolveDraft('discard', async () => {
    await vi.advanceTimersByTimeAsync(2000)
    entries.set(key, 'replacement')
    return true
  })
  expect(upload).not.toHaveBeenCalled()
  expect(entries.get(key)).toBe('replacement')
  expect(editor.warning.value).toContain('Another tab')
  expect(editor.plan.value!.title).toBe('Initial')
  expect(editor.editable.value).toBe(false)
})

it('permits scoped discard after a failed open without revealing the stored content', async () => {
  const { open, file, upload } = await setup()
  const editor = await open()
  editor.plan.value!.title = 'Private'
  await nextTick()
  editor.stop()
  const failed = useDriveSync(vi.fn())
  failed.unavailable('other', file.id)
  await failed.resolveDraft('discard', async () => true)
  expect(entries.size).toBe(1)
  failed.unavailable('owner', file.id)
  expect(failed.plan.value).toBeUndefined()
  await failed.resolveDraft('discard', async () => false)
  expect(entries.size).toBe(1)
  await failed.resolveDraft('discard', async () => true)
  expect(entries.size).toBe(0)
  expect(upload).not.toHaveBeenCalled()
})

it('keeps the draft and stops the scheduled write if discard fails', async () => {
  const { open, upload } = await setup()
  const editor = await open()
  editor.plan.value!.title = 'Keep'
  await nextTick()
  vi.spyOn(localStorage, 'removeItem').mockImplementation(() => { throw new Error('Unavailable') })
  await editor.resolveDraft('discard', async () => true)
  await vi.advanceTimersByTimeAsync(2000)
  expect(editor.warning.value).toContain('Could not discard')
  expect(editor.dirty.value).toBe(true)
  expect(editor.plan.value!.title).toBe('Keep')
  expect(entries.size).toBe(1)
  expect(upload).not.toHaveBeenCalled()
})

it('requires a choice for a legacy draft without a base checksum', async () => {
  const { open, upload } = await setup()
  const editor = await open()
  editor.plan.value!.title = 'Legacy'
  await nextTick()
  editor.stop()
  const [key, text] = [...entries.entries()][0]
  const legacy = JSON.parse(text)
  delete legacy.baseHash
  entries.set(key, JSON.stringify(legacy))
  const recovered = await open()
  await vi.advanceTimersByTimeAsync(2000)
  expect(recovered.conflict.value).toBe(true)
  expect(recovered.plan.value!.title).toBe('Legacy')
  expect(upload).not.toHaveBeenCalled()
})

it('recognizes a lost acknowledgement while newer edits still need saving', async () => {
  const { open, drive, upload, saved } = await setup()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new Error('Lost response')
  })
  editor.plan.value!.title = 'Mine'
  await nextTick()
  await editor.save()
  editor.plan.value!.description = 'Still typing'
  await nextTick()
  await editor.refresh()
  expect((await saved()).title).toBe('Mine')
  expect(upload).toHaveBeenCalledTimes(1)
  expect(editor.conflict.value).toBe(false)
  expect(editor.failure.value).toBe('')
  expect(editor.dirty.value).toBe(true)
  expect(entries.size).toBe(1)
  await vi.advanceTimersByTimeAsync(701)
  await vi.waitFor(() => expect(editor.dirty.value).toBe(false))
  expect((await saved()).description).toBe('Still typing')
  expect(upload).toHaveBeenCalledTimes(2)
  expect(entries.size).toBe(0)
})

it('recovers queued edits after the original tab closes before its upload returns', async () => {
  const { open, drive, upload, saved } = await setup()
  const editor = await open()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  upload.mockImplementationOnce(async (...args) => {
    await gate
    return FakeDrive.prototype.upload.call(drive, ...args)
  })
  editor.plan.value!.title = 'Sent'
  await nextTick()
  const saving = editor.save()
  await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce())
  editor.plan.value!.description = 'Queued'
  await nextTick()
  editor.stop()
  release()
  await saving
  const reopened = await open()
  expect(reopened.conflict.value).toBe(false)
  expect(reopened.dirty.value).toBe(true)
  await reopened.save()
  expect(await saved()).toMatchObject({ title: 'Sent', description: 'Queued' })
  expect(entries.size).toBe(0)
})

it('recognizes its own upload at the next preflight but still protects a later external edit', async () => {
  const { open, drive, file, upload, saved } = await setup()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new Error('Lost response')
  })
  editor.plan.value!.title = 'Mine'
  await nextTick()
  await editor.save()
  editor.plan.value!.description = 'Queued'
  await nextTick()
  await editor.save()
  expect(editor.conflict.value).toBe(false)
  expect(editor.dirty.value).toBe(true)
  const phone = await saved()
  phone.title = 'Phone'
  await saveEdits(drive, file, phone, new AbortController().signal)
  await editor.refresh()
  await vi.advanceTimersByTimeAsync(1000)
  expect(editor.conflict.value).toBe(true)
  expect((await saved()).title).toBe('Phone')
  expect(upload).toHaveBeenCalledTimes(2)
  expect(entries.size).toBe(1)
})

it('reads back a lost acknowledgement on immediate retry without uploading unchanged edits again', async () => {
  const { open, drive, upload } = await setup()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new Error('Lost response')
  })
  editor.plan.value!.title = 'Saved'
  await nextTick()
  await editor.save()
  await editor.save()
  await vi.advanceTimersByTimeAsync(1000)
  expect(editor.dirty.value).toBe(false)
  expect(entries.size).toBe(0)
  expect(upload).toHaveBeenCalledTimes(1)
})

it('sends nothing while the title is typed, whatever else asks for a save, and one save when it is left', async () => {
  const { open, upload, file, saved } = await setup()
  const editor = await open()
  editor.pause()
  for (const title of ['W', 'Wh', 'Whip']) {
    editor.plan.value!.title = title
    await vi.advanceTimersByTimeAsync(4000)
    editor.reconnect()
    await editor.refresh()
  }
  await vi.advanceTimersByTimeAsync(5000)
  expect(upload).not.toHaveBeenCalled()
  expect(file.name).toBe('Initial.breakdown')
  expect([...entries.values()][0]).toContain('Whip')
  editor.resume()
  await vi.waitFor(() => expect(editor.dirty.value).toBe(false))
  expect(upload).toHaveBeenCalledTimes(1)
  expect(file.name).toBe('Whip.breakdown')
  expect((await saved()).title).toBe('Whip')
})

it.each([
  ['Initial.breakdown', 'Whip', 'Whip.breakdown'],
  ['New Breakdown.breakdown', 'Whip', 'Whip.breakdown'],
  // From before #24.
  ['New breakdown.breakdown', 'Whip', 'Whip.breakdown'],
  ['Chosen in Drive.breakdown', 'Whip', 'Chosen in Drive.breakdown'],
  ['Initial.breakdown', ' ', 'Untitled.breakdown'],
])('a file named %s with the new title “%s” is then named %s', async (name, title, expected) => {
  const { open, file } = await setup()
  file.name = name
  const editor = await open()
  editor.plan.value!.title = title
  await nextTick()
  await editor.save()
  expect(editor.dirty.value).toBe(false)
  expect(file.name).toBe(expected)
  // The next title follows from this one.
  editor.plan.value!.title = 'Tuck'
  await nextTick()
  await editor.save()
  expect(file.name).toBe(name.startsWith('Chosen') ? name : 'Tuck.breakdown')
})

async function begun() {
  const { drive, upload } = await setup()
  const signal = new AbortController().signal
  const folders = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const workspace = { drive, signal, ...folders }
  const id = (await beginDocument(workspace, [folders.breakdowns], async () => false))!
  const created = vi.fn()
  async function open() {
    const { doc, file, plan } = newDocument('owner', id)!
    const sync = useDriveSync(vi.fn())
    sync.start({ ...workspace, documents: createDocumentCache(workspace) }, signal, { file, plan }, undefined,
      { doc, created, confirmShared: async () => false })
    await nextTick()
    return sync
  }
  const found = () => drive.files.filter(file => file.id === id)
  return { id, drive, upload, created, open, found, saved: async () => readDocument(await drive.contents.get(id)!.text()) }
}

it('a new Breakdown is created by the first save with input, and polls and empty saves leave Drive alone', async () => {
  const { id, open, upload, created, drive, found } = await begun()
  const editor = await open()
  const metadata = vi.spyOn(drive, 'metadata')
  editor.plan.value!.title = ''
  await vi.advanceTimersByTimeAsync(5000)
  await editor.refresh()
  expect(editor.dirty.value).toBe(false)
  expect(entries.size).toBe(0)
  expect(metadata.mock.calls.filter(([ref]) => ref.id === id)).toEqual([])
  expect(upload).not.toHaveBeenCalled()
  editor.plan.value!.title = 'Whip'
  await nextTick()
  await editor.save()
  expect(found()).toMatchObject([{ name: 'Whip.breakdown' }])
  expect(created).toHaveBeenCalledTimes(1)
  expect(editor.absent.value).toBeUndefined()
  expect(entries.size).toBe(0)
  editor.plan.value!.title = 'Tuck'
  await nextTick()
  await editor.save()
  expect(found()).toMatchObject([{ name: 'Tuck.breakdown' }])
  expect(upload).toHaveBeenCalledTimes(2)
})

it('edits typed while a new Breakdown is created are kept and saved after it', async () => {
  const { open, upload, drive, saved } = await begun()
  const editor = await open()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  upload.mockImplementationOnce(async (...args) => {
    await gate
    return FakeDrive.prototype.upload.call(drive, ...args)
  })
  editor.plan.value!.title = 'Whip'
  await nextTick()
  const saving = editor.save()
  await vi.waitFor(() => expect(upload).toHaveBeenCalled())
  editor.plan.value!.song = 'Typed meanwhile'
  await nextTick()
  release()
  await saving
  expect(editor.plan.value!.song).toBe('Typed meanwhile')
  await vi.advanceTimersByTimeAsync(700)
  await vi.waitFor(() => expect(editor.dirty.value).toBe(false))
  expect(await saved()).toMatchObject({ title: 'Whip', song: 'Typed meanwhile' })
})

it.each([true, false])('after a lost answer and more typing, a reopened new Breakdown is one file with the latest (landed: %s)', async landed => {
  const { open, upload, drive, found, saved } = await begun()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    if (landed) await FakeDrive.prototype.upload.call(drive, ...args)
    throw new TypeError('Failed to fetch')
  })
  editor.plan.value!.title = 'Whip'
  await nextTick()
  await editor.save()
  expect(editor.failure.value).toContain('unconfirmed')
  expect(editor.file.value).toBeDefined()
  editor.pause()
  editor.plan.value!.title = 'Tuck'
  await nextTick()
  editor.stop()

  const reopened = await open()
  expect(reopened.plan.value!.title).toBe('Tuck')
  await vi.advanceTimersByTimeAsync(700)
  await vi.waitFor(() => expect(reopened.saving.value).toBe(false))
  await vi.advanceTimersByTimeAsync(700)
  await vi.waitFor(() => expect(reopened.dirty.value).toBe(false))
  expect(found()).toMatchObject([{ name: 'Tuck.breakdown' }])
  expect((await saved()).title).toBe('Tuck')
  expect(entries.size).toBe(0)
})

it('a new Breakdown that landed and was then changed elsewhere is a conflict, not overwritten', async () => {
  const { id, open, upload, drive, created, saved } = await begun()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new TypeError('Failed to fetch')
  })
  editor.plan.value!.title = 'Mine'
  await nextTick()
  await editor.save()
  const signal = new AbortController().signal
  await saveEdits(drive, { id }, { ...await saved(), title: 'Theirs' }, signal)
  const writes = upload.mock.calls.length
  await editor.save()
  expect(editor.conflict.value).toBe(true)
  expect(editor.dirty.value).toBe(true)
  expect(editor.plan.value!.title).toBe('Mine')
  expect(created).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(5000)
  expect(upload).toHaveBeenCalledTimes(writes)
  expect((await saved()).title).toBe('Theirs')
  // The draft is an ordinary one now, so reopening reads the file.
  expect([...entries.values()].map(text => JSON.parse(text).create)).toEqual([undefined])
})

it('edits that are undone before the save send nothing, and a real change still does', async () => {
  const { open, upload, saved } = await setup()
  const editor = await open()
  const before = structuredClone(await saved())
  editor.pause()
  editor.plan.value!.title = 'Other'
  await nextTick()
  editor.plan.value!.title = 'Initial'
  await nextTick()
  editor.resume()
  editor.plan.value!.patterns.reverse()
  await nextTick()
  editor.plan.value!.patterns.reverse()
  await vi.advanceTimersByTimeAsync(2000)
  expect(editor.dirty.value).toBe(false)
  expect(upload).not.toHaveBeenCalled()
  expect(entries.size).toBe(0)
  expect(editor.plan.value).toEqual(before)
  editor.plan.value!.title = 'Whip'
  await nextTick()
  await editor.save()
  expect((await saved()).title).toBe('Whip')
})

it('edits undone while an earlier version is unconfirmed are still sent', async () => {
  const { open, upload, drive, saved } = await setup()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new TypeError('Failed to fetch')
  })
  editor.plan.value!.title = 'Landed'
  await nextTick()
  await editor.save()
  expect((await saved()).title).toBe('Landed')
  editor.plan.value!.title = 'Initial'
  await nextTick()
  await editor.save()
  await vi.advanceTimersByTimeAsync(2000)
  await vi.waitFor(() => expect(editor.dirty.value).toBe(false))
  expect((await saved()).title).toBe('Initial')
})

it('a new Breakdown whose title is typed and cleared leaves no draft', async () => {
  const { open, upload } = await begun()
  const editor = await open()
  editor.pause()
  editor.plan.value!.title = 'Oops'
  await nextTick()
  expect(entries.size).toBe(1)
  editor.plan.value!.title = ''
  await nextTick()
  expect(entries.size).toBe(0)
  editor.plan.value!.title = 'Whip'
  await nextTick()
  expect(entries.size).toBe(1)
  expect(JSON.parse([...entries.values()][0]).create).toBeDefined()
  expect(upload).not.toHaveBeenCalled()
})
