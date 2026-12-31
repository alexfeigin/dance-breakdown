import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDocumentCache } from '../../composables/documentCache'
import { useDriveSync } from '../../composables/driveSync'
import { discoverWorkspace } from '../drive/drive'
import { openDocument, readDocument, saveEdits } from '../drive/driveDocuments'
import { noteWritten } from '../drive/driveDraft'
import type { EditLease } from '../drive/editLease'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { FakeDrive } from './fakeDrive'
import { save } from './work'
import { fakeStorage } from './fakeKv'
import { driveDocument, driveDraft } from '../migration/__tests__/oldFormats'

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
const drafts = () => [...entries.values()].map(text => JSON.parse(text).plans[0].title)

/** Lets timers run, and the checksums that fake timers don't wait for. */
async function pass(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 20; i++) await crypto.subtle.digest('SHA-256', new Uint8Array(1))
}

let leases = 0
/** `lose` is what the browser knows. `end` is when the tab hears of it. */
function fakeLease() {
  const ended = new AbortController()
  let lost = false
  const lease: EditLease = {
    id: 'lease-' + ++leases, signal: ended.signal, release: () => ended.abort(),
    check: async () => { if (lost || ended.signal.aborted) throw new Error('Lost') },
  }
  return Object.assign(lease, { lose: () => { lost = true }, end: () => { lost = true; ended.abort() } })
}

async function setup() {
  const drive = new FakeDrive('owner')
  const folders = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, forever)
  const workspace = { drive, signal: forever, ...folders, account: { permissionId: 'owner' } }
  const { file } = await save(workspace, makeBreakdown({ title: 'Initial', patterns: [makeSegment()] }), undefined, forever)
  const read = async () => structuredClone(await openDocument(drive, file, forever))
  async function open(lease?: EditLease) {
    const sync = useDriveSync(vi.fn(), true)
    sync.start({ ...workspace, documents: createDocumentCache(workspace) }, forever, await read(), lease)
    await nextTick()
    return Object.assign(sync, {
      async type(title: string) {
        sync.breakdown.value!.title = title
        await nextTick()
      },
      async take(...args: Parameters<typeof sync.claim>) {
        sync.claim(...args)
        await nextTick()
      },
    })
  }
  // Drive's answers don't change after they arrive.
  const upload = vi.spyOn(drive, 'upload').mockImplementation(async (...args) =>
    structuredClone(await FakeDrive.prototype.upload.call(drive, ...args)))
  const saved = async () => readDocument(await drive.contents.get(file.id)!.text()).title
  /** The next upload's bytes have left, so losing the lease can't stop them. Drive takes them once released. */
  function lateUpload() {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    upload.mockImplementationOnce(async ({ beforeSend: _, ...file }) => {
      await gate
      return FakeDrive.prototype.upload.call(drive, file, forever)
    })
    return release
  }
  return { drive, file, workspace, open, read, upload, saved, lateUpload }
}


it('edits the browser cannot store stay in their tab, unsaved, until editing returns', async () => {
  const { open, saved } = await setup()
  const a = await open(fakeLease())
  const write = vi.mocked(localStorage.setItem).getMockImplementation()!
  vi.mocked(localStorage.setItem).mockImplementation(() => { throw Error('Quota') })
  await a.type('Only here')
  expect(a.durable.value).toBe(false)
  a.relinquish()
  await pass(5000)
  expect([a.dirty.value, a.breakdown.value!.title, await saved()]).toEqual([true, 'Only here', 'Initial'])
  expect(a.warning.value).toContain('only in this tab')
  vi.mocked(localStorage.setItem).mockImplementation(write)
  // Another tab saved meanwhile. The edits come back as a conflict, never on top.
  const b = await open(fakeLease())
  await b.type('Newer')
  await b.save()
  b.relinquish()
  await a.take(fakeLease(), undefined)
  await a.save()
  expect([a.conflict.value, a.breakdown.value!.title, await saved()]).toEqual([true, 'Only here', 'Newer'])
})

it('a tab that wakes up after losing the lease cannot write to its successor’s draft or to Drive', async () => {
  const { open, upload, saved } = await setup()
  const lease = fakeLease()
  const a = await open(lease)
  await a.type('Before freezing')
  lease.lose()
  const b = await open()
  await b.take(fakeLease())
  await b.type('Successor')
  expect(drafts()).toEqual(['Successor'])
  // A hasn't heard yet. It types on and tries to save.
  await a.type('After waking')
  expect(drafts().sort()).toEqual(['After waking', 'Successor'])
  await a.save()
  expect(await saved()).toBe('Initial')
  lease.end()
  a.relinquish()
  expect(a.dirty.value).toBe(false)
  await b.save()
  expect(await saved()).toBe('Successor')
  expect(drafts()).toEqual(['After waking'])
  b.relinquish()
  // What only A had comes back as a conflict.
  const c = await open()
  await c.take(fakeLease())
  await pass(5000)
  expect([c.conflict.value, c.breakdown.value!.title, await saved()]).toEqual([true, 'After waking', 'Successor'])
  expect(upload.mock.calls.length).toBe(2)
})

it('brings a newer version back when the previous tab’s upload lands on top of it', async () => {
  const { drive, file, workspace, open, saved, lateUpload } = await setup()
  const lease = fakeLease()
  const a = await open(lease)
  await a.type('First')
  const release = lateUpload()
  void a.save()
  await pass()
  lease.lose()
  const b = await open()
  await b.take(fakeLease(), undefined)
  await b.type('Second')
  await b.save()
  expect(await saved()).toBe('Second')
  release()
  await pass()
  expect(await saved()).toBe('First')
  await b.refresh()
  expect(b.rescued.value).toBe(1)
  expect(b.warning.value).toContain('your newer version. Yours is kept as a draft.')
  await b.take(fakeLease())
  await pass(5000)
  expect([b.conflict.value, b.breakdown.value!.title, await saved()]).toEqual([true, 'Second', 'First'])
  await b.resolveDraft('discard', async () => true)

  // Another device's version waits for a choice, and an upload from here lands on top of it.
  const arrive = lateUpload()
  await b.type('Third')
  const saving = b.save()
  await pass()
  b.detach()
  await saveEdits(drive, file, makeBreakdown({ title: 'From the phone' }), forever)
  b.attach({ ...workspace, documents: createDocumentCache(workspace) }, forever)
  await pass()
  expect([b.conflict.value, b.theirs.value?.title]).toEqual([true, 'From the phone'])
  arrive()
  await saving
  await pass()
  expect(await saved()).toBe('Third')
  await b.refresh()
  await pass(5000)
  expect([b.dirty.value, b.breakdown.value!.title]).toEqual([false, 'Third'])
  await b.take(fakeLease())
  expect([b.conflict.value, b.breakdown.value!.title, b.theirs.value?.title]).toEqual([true, 'From the phone', 'Third'])
})

it('a document or draft that can’t be read, or isn’t what Drive names, stays as it is', async () => {
  const current = driveDocument.text
  const version = (number: number) => current.replace('"schemaVersion":2', '"schemaVersion":' + number)
  const { drive, file, workspace, upload } = await setup()
  const put = (text: string) => FakeDrive.prototype.upload.call(drive, { id: file.id, data: new Blob([text]) }, forever)
  const bytes = () => drive.contents.get(file.id)!.text()
  /** Opens it like the app does. */
  async function begin() {
    upload.mockClear()
    const lease = fakeLease()
    const sync = useDriveSync(vi.fn(), true)
    sync.start({ ...workspace, documents: createDocumentCache(workspace) }, forever, await openDocument(drive, file, forever), lease)
    await nextTick()
    return sync
  }

  // From a version that isn't read any more, one that isn't there yet, or damaged. It isn't opened at all.
  for (const [text, why] of [[version(1), 'unsupported'], [version(3), 'newer version'], [current.replace('"bpm":96', '"bpm":"fast"'), 'Damaged']]) {
    await put(text)
    await expect(begin()).rejects.toThrow(why)
    expect([await bytes(), upload.mock.calls.length]).toEqual([text, 0])
  }
  // Drive's two answers can be of different versions. Bytes that aren't the ones it names are never taken for them.
  const stale = vi.spyOn(drive, 'download')
  const old = () => stale.mockResolvedValueOnce(new Blob([current]))
  old()
  await put(version(3))
  await expect(begin()).rejects.toThrow('newer version')
  old()
  old()
  await expect(begin()).rejects.toThrow('can’t confirm')
  old()
  await put(current.replace('For Friday', 'Edited on a phone'))
  expect((await begin()).breakdown.value!.description).toBe('Edited on a phone')

  // Somebody put something there that the app doesn't know, after the draft was typed. So it competes, although the Breakdown is as it was.
  const stored = driveDraft()
  const key = stored.key.replace('ana', 'owner').replace('routine', file.id)
  const added = current.replace(/}$/, ',"library":[{"id":"m1","name":"Pivot"}]}')
  await put(added)
  entries.set(key, stored.raw)
  // As after a reload of the tab that typed it, so nobody is asked before it is saved.
  noteWritten('owner', file.id, true)
  const competing = await begin()
  await pass(5000)
  expect([competing.conflict.value, competing.breakdown.value!.title, await bytes(), upload.mock.calls.length])
    .toEqual([true, 'Typed before the update', added, 0])
  competing.relinquish()
  noteWritten('owner', file.id, false)

  // A draft of another version stays too, or one with a document of another version, and nothing is stored over it.
  await put(current)
  const draft = JSON.parse(stored.raw)
  for (const other of [{ draftVersion: 2 }, { draftVersion: undefined }, { schemaVersion: 1 }, { schemaVersion: 3 }]) {
    entries.clear()
    const raw = JSON.stringify({ ...draft, ...other })
    entries.set(key, raw)
    const sync = await begin()
    expect([sync.breakdown.value!.title, sync.warning.value]).toEqual(['Routine', expect.stringContaining('Cannot read the browser draft')])
    sync.breakdown.value!.title = 'Typed now'
    await nextTick()
    await pass(5000)
    expect([[...entries], await bytes()], JSON.stringify(other)).toEqual([[[key, raw]], current])
    sync.relinquish()
  }
})
