import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDriveSync } from '../../composables/driveSync'
import { createDocumentCache } from '../../composables/documentCache'
import { discoverWorkspace } from '../drive/drive'
import { beginDocument, finishDocument, newDocument } from '../drive/driveCreate'
import { newDrafts } from '../drive/driveDraft'
import { openDocument, readDocument, saveEdits } from '../drive/driveDocuments'
import { ConnectionLost, MissingFile } from '../drive/driveErrors'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { FakeDrive } from './fakeDrive'
import { save } from './work'

const entries = new Map<string, string>()
beforeEach(() => {
  vi.useFakeTimers()
  entries.clear()
  vi.stubGlobal('localStorage', {
    get length() { return entries.size },
    key: (index: number) => [...entries.keys()][index] ?? null,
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
  const { file } = await save(workspace, makeBreakdown({
    title: 'Initial', patterns: [makeSegment({ title: 'A' }), makeSegment({ title: 'B' })],
  }), undefined, signal)
  const upload = vi.spyOn(drive, 'upload')
  const as = (account: string) => ({ ...workspace, account: { permissionId: account }, documents: createDocumentCache(workspace) })
  async function open(account = 'owner') {
    const sync = useDriveSync(vi.fn())
    const remote = await openDocument(drive, file, signal)
    sync.start(as(account), signal, structuredClone(remote))
    await nextTick()
    return sync
  }
  const saved = async () => readDocument(await drive.contents.get(file.id)!.text())
  return { drive, file, upload, open, saved, signal, target: as('owner') }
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
  editor.breakdown.value!.title = 'First'
  await nextTick()
  const first = editor.save()
  editor.breakdown.value!.patterns.reverse()
  Object.assign(editor.breakdown.value!.patterns[0], { timestamp: 3, leaders: 'Step', followers: 'Turn' })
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
  expect(reader.breakdown.value).toEqual(await saved())
  expect(reader.dirty.value).toBe(false)
  expect(upload).toHaveBeenCalledTimes(2)
})

it('retains failed drafts through a different account, a failed retry and loss of edit rights', async () => {
  const { open, file, upload, drive, saved } = await setup()
  const editor = await open()
  drive.writable = false
  editor.breakdown.value!.title = 'Recover'
  await nextTick()
  await editor.save()
  expect(editor.failure.value).toContain('Quota')
  editor.stop()
  const other = await open('other')
  await vi.advanceTimersByTimeAsync(2000)
  expect(other.breakdown.value!.title).toBe('Initial')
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

  // One that never reached Drive is only listed for its account too, before and after a reload.
  const { id, open: create } = await begun()
  expect(newDocument('other', id)).toBeUndefined()
  const creating = await create()
  creating.breakdown.value!.title = 'Not in Drive'
  await nextTick()
  creating.stop()
  finishDocument('owner', id)
  expect(newDrafts('owner')).toMatchObject([{ title: 'Not in Drive' }])
  expect(newDrafts('other')).toEqual([])
  expect(newDocument('other', id)).toBeUndefined()
})

it('warns on quota failure and still saves the current revision to Drive', async () => {
  const { open, saved } = await setup()
  const editor = await open()
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Quota') })
  editor.breakdown.value!.title = 'In memory'
  await nextTick()
  expect(editor.durable.value).toBe(false)
  expect(editor.warning.value).toContain('Keep this tab open')
  await editor.save()
  expect((await saved()).title).toBe('In memory')
  expect(editor.warning.value).toBe('')

  // Storage that can't be read for a moment stops nothing for good.
  vi.mocked(localStorage.setItem).mockRestore()
  const read = vi.spyOn(localStorage, 'getItem').mockImplementation(() => { throw new Error('Unreadable') })
  editor.breakdown.value!.title = 'Unreadable'
  await nextTick()
  await editor.save()
  read.mockRestore()
  await vi.advanceTimersByTimeAsync(3000)
  await vi.waitFor(async () => expect((await saved()).title).toBe('Unreadable'))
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
  old.breakdown.value!.title = 'Earlier'
  await nextTick()
  const saving = old.save()
  await vi.waitFor(() => expect(upload).toHaveBeenCalledOnce())
  old.stop()
  const current = await open()
  current.breakdown.value!.title = 'Later'
  await nextTick()
  release()
  await saving
  expect(current.breakdown.value!.title).toBe('Later')
  expect([...entries.values()][0]).toContain('Later')
  expect(current.dirty.value).toBe(true)
})

it('protects phone notes when a laptop reopens an older offline draft', async () => {
  const { open, file, drive, upload, saved } = await setup()
  const laptop = await open()
  drive.writable = false
  laptop.breakdown.value!.title = 'Laptop title'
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
  expect(reopened.breakdown.value!.title).toBe('Laptop title')
  expect(reopened.conflict.value).toBe(true)
  reopened.reconnect()
  await reopened.resolveDraft('overwrite', async () => false)
  expect(entries.size).toBe(1)
  expect(upload).toHaveBeenCalledTimes(2)
  // A version that the user hasn't seen isn't replaced by their answer about the one before.
  phone.patterns[0].leaders = 'More phone notes'
  await saveEdits(drive, file, phone, new AbortController().signal)
  await reopened.resolveDraft('overwrite', async () => true)
  expect((await saved()).patterns[0].leaders).toBe('More phone notes')
  expect(reopened.conflict.value).toBe(true)
  expect(reopened.theirs.value?.patterns[0].leaders).toBe('More phone notes')
  await reopened.resolveDraft('overwrite', async () => true)
  expect((await saved()).title).toBe('Laptop title')
  expect(entries.size).toBe(0)

  // Edited here and there again. Then the phone takes its edit back, so there is nothing to choose any more.
  const base = await drive.contents.get(file.id)!.text()
  const put = (text: string) => FakeDrive.prototype.upload.call(drive, { id: file.id, data: new Blob([text]) }, new AbortController().signal)
  reopened.breakdown.value!.title = 'Laptop title 2'
  await nextTick()
  phone.patterns[0].leaders = 'Phone notes 2'
  await saveEdits(drive, file, phone, new AbortController().signal)
  await reopened.refresh()
  expect(reopened.conflict.value).toBe(true)
  await put(base)
  await reopened.refresh()
  expect(reopened.conflict.value).toBe(false)
  expect(reopened.breakdown.value!.title).toBe('Laptop title 2')
  // What the phone writes after that hasn't been seen, whether the app looks first or just saves.
  phone.patterns[0].leaders = 'Phone notes 3'
  await saveEdits(drive, file, phone, new AbortController().signal)
  await vi.advanceTimersByTimeAsync(5000)
  await vi.waitFor(() => expect(reopened.conflict.value).toBe(true))
  expect(reopened.theirs.value?.patterns[0].leaders).toBe('Phone notes 3')
  expect((await saved()).patterns[0].leaders).toBe('Phone notes 3')
  // Gone again, and this time the edits get to Drive by themselves.
  await put(base)
  reopened.reconnect()
  await vi.waitFor(() => expect(reopened.conflict.value).toBe(false))
  await vi.advanceTimersByTimeAsync(5000)
  await vi.waitFor(() => expect(reopened.dirty.value).toBe(false))
  expect((await saved()).title).toBe('Laptop title 2')
  expect(entries.size).toBe(0)

  // Keeping the version in Drive gives up the one here only for the version that was shown.
  const latest = await drive.contents.get(file.id)!.text()
  reopened.breakdown.value!.title = 'Laptop title 3'
  await nextTick()
  const compete = async (leaders: string) => {
    phone.patterns[0].leaders = leaders
    await saveEdits(drive, file, phone, new AbortController().signal)
  }
  await compete('Phone notes 4')
  await reopened.refresh()
  await compete('Phone notes 5')
  await reopened.resolveDraft('discard', async () => true)
  expect([reopened.conflict.value, reopened.breakdown.value!.title, reopened.theirs.value?.patterns[0].leaders]).toEqual([true, 'Laptop title 3', 'Phone notes 5'])
  expect(entries.size).toBe(1)
  // Nor if Drive can't tell which one it has.
  drive.getErrors.set(file.id, new ConnectionLost())
  await reopened.resolveDraft('discard', async () => true)
  expect([reopened.conflict.value, reopened.breakdown.value!.title, entries.size]).toEqual([true, 'Laptop title 3', 1])
  expect(reopened.warning.value).toContain('nothing was discarded')
  drive.getErrors.clear()
  // Nor if there is nothing to choose any more.
  await put(latest)
  await reopened.resolveDraft('discard', async () => true)
  expect([reopened.conflict.value, reopened.breakdown.value!.title]).toEqual([false, 'Laptop title 3'])
  await compete('Phone notes 6')
  await reopened.refresh()
  await reopened.resolveDraft('discard', async () => true)
  expect([reopened.dirty.value, reopened.breakdown.value!.patterns[0].leaders, entries.size]).toEqual([false, 'Phone notes 6', 0])

  // The file goes while the user has to choose. That keeps the edits, and discarding them still works.
  reopened.breakdown.value!.title = 'Laptop title 4'
  await nextTick()
  await compete('Phone notes 7')
  await reopened.refresh()
  drive.getErrors.set(file.id, new MissingFile('Missing'))
  await reopened.resolveDraft('discard', async () => true)
  expect([reopened.file.value, entries.size]).toEqual([undefined, 1])
  await reopened.resolveDraft('discard', async () => true)
  expect([reopened.dirty.value, entries.size]).toEqual([false, 0])
})

it('checks the draft base again when Drive changes between reopen and retry', async () => {
  const { open, file, drive, saved, upload } = await setup()
  const editor = await open()
  editor.breakdown.value!.title = 'Draft'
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
  recovered.breakdown.value!.description = 'More edits'
  await nextTick()
  recovered.stop()
  const again = await open()
  expect(again.conflict.value).toBe(true)
  await again.resolveDraft('discard', async () => true)
  expect(again.breakdown.value!.title).toBe('Newer')
  expect(entries.size).toBe(0)

  // A draft that doesn't say which version it is based on needs a choice too.
  again.breakdown.value!.title = 'Legacy'
  await nextTick()
  again.stop()
  const [[key, text]] = [...entries]
  entries.set(key, JSON.stringify({ ...JSON.parse(text), baseHash: undefined }))
  const legacy = await open()
  await vi.advanceTimersByTimeAsync(2000)
  expect(legacy.conflict.value).toBe(true)
  expect(legacy.breakdown.value!.title).toBe('Legacy')
  expect((await saved()).title).toBe('Newer')
})

it('recognizes a lost acknowledgement while newer edits still need saving', async () => {
  const { open, drive, file, upload, saved, signal, target } = await setup()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new Error('Lost response')
  })
  editor.breakdown.value!.title = 'Mine'
  await nextTick()
  await editor.save()
  editor.breakdown.value!.description = 'Still typing'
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

  // Undoing an edit whose save is unconfirmed is an edit too.
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new TypeError('Failed to fetch')
  })
  editor.stop()
  const undoing = await open()
  undoing.breakdown.value!.title = 'Landed'
  await nextTick()
  await undoing.save()
  expect((await saved()).title).toBe('Landed')
  undoing.breakdown.value!.title = 'Mine'
  await nextTick()
  await undoing.save()
  await vi.advanceTimersByTimeAsync(2000)
  await vi.waitFor(() => expect(undoing.dirty.value).toBe(false))
  expect((await saved()).title).toBe('Mine')

  // Many uploads get no answer, and the oldest one arrives last. Meanwhile access was gone for a moment.
  const late: (() => Promise<unknown>)[] = []
  for (let i = 1; i <= 25; i++) {
    const description = 'Try ' + i
    upload.mockImplementationOnce(async (...args) => {
      late.push(() => FakeDrive.prototype.upload.call(drive, ...args))
      throw new TypeError('Failed to fetch')
    })
    undoing.breakdown.value!.description = description
    await nextTick()
    await undoing.save()
  }
  undoing.breakdown.value!.description = 'Three'
  await nextTick()
  await late[0]()
  file.trashed = true
  await undoing.refresh()
  file.trashed = false
  undoing.start(target, signal, await openDocument(drive, file, signal))
  expect(undoing.conflict.value).toBe(false)
  await vi.advanceTimersByTimeAsync(2000)
  await vi.waitFor(() => expect(undoing.dirty.value).toBe(false))
  expect((await saved()).description).toBe('Three')
})

async function begun() {
  const { drive, upload } = await setup()
  const signal = new AbortController().signal
  const folders = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const workspace = { drive, signal, ...folders }
  const id = (await beginDocument(workspace, [folders.breakdowns], async () => false))!
  const created = vi.fn()
  async function open() {
    const { doc, file, breakdown } = newDocument('owner', id)!
    const sync = useDriveSync(vi.fn())
    sync.start({ ...workspace, documents: createDocumentCache(workspace) }, signal, { file, breakdown, older: undefined, sameAs: [] }, undefined,
      { doc, created, confirmShared: async () => false })
    await nextTick()
    return sync
  }
  const found = () => drive.files.filter(file => file.id === id)
  return { id, drive, upload, created, open, found, saved: async () => readDocument(await drive.contents.get(id)!.text()) }
}

it('a new Breakdown that landed and was then changed elsewhere is a conflict, not overwritten', async () => {
  const { id, open, upload, drive, created, saved } = await begun()
  const editor = await open()
  upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(drive, ...args)
    throw new TypeError('Failed to fetch')
  })
  editor.breakdown.value!.title = 'Mine'
  await nextTick()
  await editor.save()
  const signal = new AbortController().signal
  await saveEdits(drive, { id }, { ...await saved(), title: 'Theirs' }, signal)
  const writes = upload.mock.calls.length
  await editor.save()
  expect(editor.conflict.value).toBe(true)
  expect(editor.dirty.value).toBe(true)
  expect(editor.breakdown.value!.title).toBe('Mine')
  expect(created).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(5000)
  expect(upload).toHaveBeenCalledTimes(writes)
  expect((await saved()).title).toBe('Theirs')
  // The draft is an ordinary one now, so reopening reads the file.
  expect([...entries.values()].map(text => JSON.parse(text).create)).toEqual([undefined])

  // An earlier version of the app sent it, and somebody edits it just before its upgrade gets there.
  const next = await begun()
  const other = await next.open()
  const put = (text: string) => FakeDrive.prototype.upload.call(next.drive, { id: next.id, data: new Blob([text]) }, signal)
  next.upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(next.drive, ...args)
    throw new TypeError('Failed to fetch')
  })
  other.breakdown.value!.title = 'Mine'
  await nextTick()
  await other.save()
  const sent = (await next.drive.contents.get(next.id)!.text()).replace('"schemaVersion":2', '"schemaVersion":1')
  await put(sent)
  other.breakdown.value!.title = 'Mine, edited'
  await nextTick()
  next.upload.mockImplementationOnce(async () => {
    await put(sent.replace('"title":"Mine"', '"title":"Phone"'))
    throw new TypeError('Failed to fetch')
  })
  await other.save()
  await vi.advanceTimersByTimeAsync(5000)
  expect([other.conflict.value, other.breakdown.value!.title, (await next.saved()).title]).toEqual([true, 'Mine, edited', 'Phone'])
})

it('discards only the draft that the question was about', async () => {
  const { open, file, upload } = await setup()
  const editor = await open()
  editor.breakdown.value!.title = 'Unsaved'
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
  expect(editor.breakdown.value!.title).toBe('Initial')
  expect(editor.editable.value).toBe(false)

  // If it can't be removed, nothing is dropped.
  entries.clear()
  const kept = await open()
  kept.breakdown.value!.title = 'Keep'
  await nextTick()
  vi.spyOn(localStorage, 'removeItem').mockImplementationOnce(() => { throw new Error('Unavailable') })
  await kept.resolveDraft('discard', async () => true)
  expect(kept.warning.value).toContain('Could not discard')
  expect(kept.breakdown.value!.title).toBe('Keep')
  expect(entries.size).toBe(1)
  kept.stop()

  // One account's failed page can't discard the draft of another.
  entries.clear()
  const mine = await open()
  mine.breakdown.value!.title = 'Private'
  await nextTick()
  // It was sent, and nobody knows whether it arrived. The question about it says so, also after a failed open.
  upload.mockRejectedValueOnce(new ConnectionLost())
  await mine.save()
  mine.stop()
  const failed = useDriveSync(vi.fn())
  failed.unavailable('other', file.id)
  await failed.resolveDraft('discard', async () => true)
  expect(entries.size).toBe(1)
  failed.unavailable('owner', file.id)
  expect(failed.breakdown.value).toBeUndefined()
  expect(failed.unanswered()).toBe(true)
  await failed.resolveDraft('discard', async () => false)
  expect(entries.size).toBe(1)
  await failed.resolveDraft('discard', async () => true)
  expect(entries.size).toBe(0)
  expect(upload).toHaveBeenCalledTimes(1)
})

it('renames a file with its title, unless it was renamed in Drive', async () => {
  for (const [name, title, expected, next] of [
    ['Initial.breakdown', 'Whip', 'Whip.breakdown', 'Tuck.breakdown'],
    ['Initial.breakdown', ' ', 'Untitled.breakdown', 'Tuck.breakdown'],
    ['Chosen in Drive.breakdown', 'Whip', 'Chosen in Drive.breakdown', 'Chosen in Drive.breakdown'],
  ]) {
    const { open, file } = await setup()
    file.name = name
    const editor = await open()
    editor.breakdown.value!.title = title
    await nextTick()
    await editor.save()
    expect(editor.dirty.value).toBe(false)
    expect(file.name).toBe(expected)
    editor.breakdown.value!.title = 'Tuck'
    await nextTick()
    await editor.save()
    expect(file.name).toBe(next)
    editor.stop()
  }
})

it('a new Breakdown whose answer was lost becomes one file with the latest edits', async () => {
  for (const landed of [true, false]) {
    const { open, upload, drive, found, saved } = await begun()
    const editor = await open()
    upload.mockImplementationOnce(async (...args) => {
      if (landed) await FakeDrive.prototype.upload.call(drive, ...args)
      throw new TypeError('Failed to fetch')
    })
    editor.breakdown.value!.title = 'Whip'
    await nextTick()
    await editor.save()
    expect(editor.failure.value).toContain('didn’t confirm')
    expect(editor.file.value).toBeDefined()
    editor.pause()
    editor.breakdown.value!.title = 'Tuck'
    await nextTick()
    editor.stop()

    const reopened = await open()
    expect(reopened.breakdown.value!.title).toBe('Tuck')
    await vi.advanceTimersByTimeAsync(700)
    await vi.waitFor(() => expect(reopened.saving.value).toBe(false))
    await vi.advanceTimersByTimeAsync(700)
    await vi.waitFor(() => expect(reopened.dirty.value).toBe(false))
    expect(found()).toMatchObject([{ name: 'Tuck.breakdown' }])
    expect((await saved()).title).toBe('Tuck')
    expect(entries.size).toBe(0)
    reopened.stop()
  }
})
