import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDriveSync } from '../../composables/driveSync'
import { createDocumentCache } from '../../composables/documentCache'
import { discoverWorkspace } from '../drive'
import { openDocument, readDocument, saveLocal } from '../driveDocuments'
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
