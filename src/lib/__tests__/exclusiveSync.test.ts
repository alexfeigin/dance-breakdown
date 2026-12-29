import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDocumentCache } from '../../composables/documentCache'
import { useDriveSync } from '../../composables/driveSync'
import { discoverWorkspace } from '../drive/drive'
import { openDocument, readDocument, saveEdits } from '../drive/driveDocuments'
import type { EditLease } from '../drive/editLease'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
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
