import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDocumentCache } from '../../composables/documentCache'
import { useDriveSync } from '../../composables/driveSync'
import { discoverWorkspace } from '../drive'
import { openDocument, readDocument, saveEdits, saveLocal } from '../driveDocuments'
import { takeDraft } from '../driveDraft'
import type { EditLease } from '../editLease'
import { makeBreakdown, makePattern } from '../seed'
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
  const { file } = await saveLocal(workspace, makeBreakdown({ title: 'Initial', patterns: [makePattern()] }), undefined, forever, vi.fn())
  const read = async () => structuredClone(await openDocument(drive, file, forever))
  async function open(lease?: EditLease) {
    const sync = useDriveSync(vi.fn(), true)
    sync.start({ ...workspace, documents: createDocumentCache(workspace) }, forever, await read(), lease)
    await nextTick()
    return Object.assign(sync, {
      async type(title: string) {
        sync.plan.value!.title = title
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
  return { drive, file, open, read, upload, saved, lateUpload }
}

it('a viewing tab neither shows nor saves another tab’s draft, and follows Drive', async () => {
  const { open, upload, saved } = await setup()
  const editor = await open(fakeLease())
  await editor.type('Draft')
  const viewer = await open()
  await pass()
  expect([viewer.plan.value!.title, viewer.dirty.value, viewer.editable.value]).toEqual(['Initial', false, true])
  await viewer.save()
  expect(upload).not.toHaveBeenCalled()
  await pass(1000)
  expect(await saved()).toBe('Draft')
  await viewer.refresh()
  expect(viewer.plan.value!.title).toBe('Draft')
  expect(entries.size).toBe(0)
})

it('unsaved edits go to the next owner with their base, and are saved once', async () => {
  const { open, upload, saved } = await setup()
  const a = await open(fakeLease())
  const b = await open()
  await a.type('Offline')
  upload.mockRejectedValueOnce(new Error('Offline'))
  await a.settle(5000)
  expect(a.durable.value).toBe(true)
  a.relinquish()
  expect([a.dirty.value, a.plan.value!.title, a.failure.value]).toEqual([false, 'Initial', ''])
  await b.take(fakeLease())
  expect([b.dirty.value, b.conflict.value, b.plan.value!.title]).toEqual([true, false, 'Offline'])
  await pass(5000)
  expect(await saved()).toBe('Offline')
  expect(upload).toHaveBeenCalledTimes(2)
  expect(entries.size).toBe(0)
})

it('a draft in conflict moves without being uploaded', async () => {
  const { drive, file, open, read, saved } = await setup()
  const a = await open(fakeLease())
  await a.type('Mine')
  const { plan } = await read()
  await saveEdits(drive, file, { ...plan, title: 'Phone' }, forever)
  await a.settle(5000)
  expect(a.conflict.value).toBe(true)
  a.relinquish()
  const b = await open()
  await b.take(fakeLease(), await read())
  await pass(5000)
  expect([b.conflict.value, b.plan.value!.title, await saved()]).toEqual([true, 'Mine', 'Phone'])
})

/** A draft in conflict whose **Keep both** was sent, but not confirmed. */
async function unfinishedCopy() {
  const all = await setup()
  const a = await all.open(fakeLease())
  await a.type('Mine')
  const { plan } = await all.read()
  await saveEdits(all.drive, all.file, { ...plan, title: 'Phone' }, forever)
  await a.settle(5000)
  all.upload.mockImplementationOnce(async (...args) => {
    await FakeDrive.prototype.upload.call(all.drive, ...args)
    throw new Error('Response lost')
  })
  expect(await a.keepBoth(forever)).toBeUndefined()
  const copies = () => all.drive.files.filter(item => item.name.includes('conflicting copy'))
  expect(copies()).toHaveLength(1)
  return { ...all, a, copies }
}

it('an unfinished Keep both moves with its draft and finishes the same document', async () => {
  const { a, open, read, copies, saved } = await unfinishedCopy()
  a.relinquish()
  const b = await open()
  await b.take(fakeLease(), await read())
  const result = await b.keepBoth(forever)
  expect(result!.file.id).toBe(copies()[0].id)
  expect([copies().length, await saved(), entries.size]).toEqual([1, 'Phone', 0])
})

it('after a handover, a new draft does not continue the last one’s Keep both', async () => {
  const { a, drive, file, open, read, copies } = await unfinishedCopy()
  a.relinquish()
  const b = await open()
  await b.take(fakeLease(), await read())
  await b.resolveDraft('discard', async () => true)
  await b.type('New edit')
  const { plan } = await read()
  await saveEdits(drive, file, { ...plan, title: 'Phone again' }, forever)
  await b.settle(5000)
  await b.keepBoth(forever)
  expect(b.failure.value).toBe('')
  expect(new Set(copies().map(item => item.id)).size).toBe(2)
})

it('what a woken tab still stores does not write to the second document its successor finished', async () => {
  const { a, open, read, copies, drive } = await unfinishedCopy()
  // Taken over while this tab was frozen. It hears of it only after another edit.
  const b = await open()
  await b.take(fakeLease(), await read())
  const first = await b.keepBoth(forever)
  await a.type('Typed on waking')
  a.relinquish()
  const c = await open()
  await c.take(fakeLease(), await read())
  expect([c.plan.value!.title, c.conflict.value]).toEqual(['Typed on waking', true])
  const second = await c.keepBoth(forever)
  expect(c.failure.value).toBe('')
  expect(second!.file.id).not.toBe(first!.file.id)
  expect(copies()).toHaveLength(2)
  expect(readDocument(await drive.contents.get(first!.file.id)!.text()).title).toBe('Mine (conflicting copy)')
})

it('edits the browser cannot store stay in their tab, unsaved, until editing returns', async () => {
  const { open, saved } = await setup()
  const a = await open(fakeLease())
  const write = vi.mocked(localStorage.setItem).getMockImplementation()!
  vi.mocked(localStorage.setItem).mockImplementation(() => { throw Error('Quota') })
  await a.type('Only here')
  expect(a.durable.value).toBe(false)
  a.relinquish()
  await pass(5000)
  expect([a.dirty.value, a.plan.value!.title, await saved()]).toEqual([true, 'Only here', 'Initial'])
  expect(a.warning.value).toContain('only in this tab')
  vi.mocked(localStorage.setItem).mockImplementation(write)
  // Another tab saved meanwhile. The edits come back as a conflict, never on top.
  const b = await open(fakeLease())
  await b.type('Newer')
  await b.save()
  b.relinquish()
  await a.take(fakeLease(), undefined)
  await a.save()
  expect([a.conflict.value, a.plan.value!.title, await saved()]).toEqual([true, 'Only here', 'Newer'])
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
  expect([c.conflict.value, c.plan.value!.title, await saved()]).toEqual([true, 'After waking', 'Successor'])
  expect(upload.mock.calls.length).toBe(2)
})

it('a woken tab that adds nothing leaves no second draft behind', async () => {
  const { open, saved } = await setup()
  const lease = fakeLease()
  const a = await open(lease)
  await a.type('Shared')
  lease.lose()
  const b = await open()
  await b.take(fakeLease())
  // A timer or the network coming back saves before A hears that it lost the lease.
  await a.save()
  lease.end()
  a.relinquish()
  expect(drafts()).toEqual(['Shared'])
  await b.save()
  expect(await saved()).toBe('Shared')
  expect(entries.size).toBe(0)
})

it('a save confirmed for a tab that lost the lease does not clear the successor’s draft', async () => {
  const { open, saved, lateUpload } = await setup()
  const lease = fakeLease()
  const a = await open(lease)
  await a.type('First')
  const release = lateUpload()
  const saving = a.save()
  await pass()
  lease.lose()
  const b = await open()
  await b.take(fakeLease())
  await b.type('Second')
  release()
  await saving
  expect(await saved()).toBe('First')
  expect(drafts()).toEqual(['Second'])
  // B recognizes that upload as part of its own draft.
  await b.save()
  await pass(1000)
  expect([await saved(), b.conflict.value, b.dirty.value]).toEqual(['Second', false, false])
})

it('brings a newer version back when the previous tab’s upload lands on top of it', async () => {
  const { open, saved, lateUpload } = await setup()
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
  expect(b.warning.value).toContain('Yours is kept as a draft.')
  await b.take(fakeLease())
  await pass(5000)
  expect([b.conflict.value, b.plan.value!.title, await saved()]).toEqual([true, 'Second', 'First'])
})

it('finds that late upload when Edit rereads Drive before the next refresh', async () => {
  const { open, read, saved, lateUpload } = await setup()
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
  b.relinquish()
  release()
  await pass()
  await b.take(fakeLease(), await read())
  expect(b.warning.value).toContain('Yours is kept as a draft.')
  await pass(5000)
  expect([b.conflict.value, b.plan.value!.title, await saved()]).toEqual([true, 'Second', 'First'])
  expect(drafts()).toEqual(['Second'])
})

it('a change that arrives after editing moved away does not stay on screen', async () => {
  const { open, saved } = await setup()
  const a = await open(fakeLease())
  a.relinquish()
  await a.type('Too late')
  await pass(5000)
  expect([a.plan.value!.title, a.dirty.value, await saved(), entries.size]).toEqual(['Initial', false, 'Initial', 0])
})

it('an edit stored while another tab is taking the draft over survives beside it', () => {
  const plan = makeBreakdown({ title: 'First' })
  const a = takeDraft('owner', 'file', 'a')
  a.replace(plan, 'base')
  vi.mocked(localStorage.removeItem).mockImplementationOnce(key => {
    a.replace({ ...plan, title: 'Woke' }, 'base')
    entries.delete(key)
  })
  const b = takeDraft('owner', 'file', 'b')
  expect(b.plan!.title).toBe('First')
  b.replace({ ...plan, title: 'Successor' }, 'base')
  expect(drafts().sort()).toEqual(['Successor', 'Woke'])
})

it('edits that could not be stored can be kept once editing and storage are back', async () => {
  const { drive, open, read, saved } = await setup()
  const a = await open(fakeLease())
  await a.type('First')
  const write = vi.mocked(localStorage.setItem).getMockImplementation()!
  vi.mocked(localStorage.setItem).mockImplementation(() => { throw Error('Quota') })
  await a.type('Only here')
  a.relinquish()
  vi.mocked(localStorage.setItem).mockImplementation(write)
  const b = await open()
  await b.take(fakeLease())
  await b.save()
  b.relinquish()
  expect(await saved()).toBe('First')
  await a.take(fakeLease(), await read())
  expect([a.conflict.value, a.durable.value, a.warning.value]).toEqual([true, true, ''])
  const result = await a.keepBoth(forever)
  expect(a.failure.value).toBe('')
  expect(result!.plan.title).toBe('Only here (conflicting copy)')
  expect(await saved()).toBe('First')
  expect(drive.files.filter(file => file.name.startsWith('Only here'))).toHaveLength(1)
  expect(entries.size).toBe(0)
})

it('a full browser storage stops the takeover and leaves the draft as it was', async () => {
  const { open, upload } = await setup()
  const a = await open(fakeLease())
  await a.type('Draft')
  a.relinquish()
  const before = [...entries]
  const write = vi.mocked(localStorage.setItem).getMockImplementation()!
  vi.mocked(localStorage.setItem).mockImplementation(() => { throw Error('Quota') })
  const b = await open()
  await b.take(fakeLease())
  expect([b.editable.value, b.dirty.value]).toEqual([false, false])
  expect(b.warning.value).toBe('Unsaved edits are waiting in this browser, but its storage is full. Free some space, then reopen this Breakdown.')
  b.relinquish()
  expect(b.warning.value).toContain('storage is full')
  expect([...entries]).toEqual(before)
  expect(upload).not.toHaveBeenCalled()
  vi.mocked(localStorage.setItem).mockImplementation(write)
  await b.take(fakeLease())
  expect([b.plan.value!.title, b.warning.value]).toEqual(['Draft', ''])
})
