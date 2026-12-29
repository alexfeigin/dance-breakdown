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
import { ConnectionLost, DriveError } from '../drive/driveErrors'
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

it('an upgrade never writes over what it may not change, can’t read or didn’t see, also not over a draft', async () => {
  const old = driveDocument.text
  const upgradedText = old.replace('"schemaVersion":1', '"schemaVersion":2')
  const theirs = old.replace('For Friday', 'Edited on a phone')
  const { drive, file, workspace, upload } = await setup()
  const put = (text: string) => FakeDrive.prototype.upload.call(drive, { id: file.id, data: new Blob([text]) }, forever)
  const bytes = () => drive.contents.get(file.id)!.text()
  /** Opens it like the app does. Resolves to what it shows, or why it can't. */
  async function begin(text: string, meanwhile: (lease: ReturnType<typeof fakeLease>) => unknown = () => {}, hasLease = true) {
    file.capabilities = { ...file.capabilities, canEdit: true }
    await put(text)
    upload.mockClear()
    const lease = fakeLease()
    const documents = createDocumentCache(workspace)
    const sync = useDriveSync(vi.fn(), true)
    const target = { ...workspace, documents }
    const remote = await openDocument(drive, file, forever)
    await meanwhile(lease)
    const found = await sync.upgrade(target, forever, remote, hasLease ? lease : undefined)
    return { found, sync, target, lease }
  }

  // What isn't understood isn't opened at all.
  for (const [text, why] of [[old.replace('"schemaVersion":1', '"schemaVersion":3'), 'newer version'], [old.replace('"bpm":96', '"bpm":"fast"'), 'Damaged']]) {
    await expect(begin(text)).rejects.toThrow(why)
    expect([await bytes(), upload.mock.calls.length]).toEqual([text, 0])
  }
  const cases: [why: string, meanwhile: (lease: ReturnType<typeof fakeLease>) => unknown, kept: string, older: string | undefined][] = [
    ['the right to edit ended', () => { file.capabilities = { ...file.capabilities, canEdit: false } }, old, 'failed'],
    ['another tab took over', lease => lease.lose(), old, 'failed'],
    ['somebody edited it', () => put(theirs), theirs, 'failed'],
    ['another browser upgraded it', () => put(upgradedText), upgradedText, undefined],
    ['Drive refused it', () => { upload.mockRejectedValueOnce(new DriveError('Full')) }, old, 'failed'],
  ]
  for (const [why, meanwhile, kept, older] of cases) {
    const { found } = await begin(old, meanwhile)
    expect([await bytes(), found.older, found.breakdown.description], why).toEqual([kept, older, kept === theirs ? 'Edited on a phone' : 'For Friday'])
    expect(upload.mock.calls.length, why).toBe(why === 'another tab took over' || why === 'Drive refused it' ? 1 : 0)
  }
  // Drive's two answers can be of different versions. Bytes that aren't the ones it names are never taken for them.
  const newer = old.replace('"schemaVersion":1', '"schemaVersion":3')
  const stale = vi.spyOn(drive, 'download').mockResolvedValueOnce(new Blob([old]))
  await expect(begin(newer)).rejects.toThrow('newer version')
  stale.mockResolvedValueOnce(new Blob([old])).mockResolvedValueOnce(new Blob([old]))
  await expect(begin(newer)).rejects.toThrow('can’t confirm')
  stale.mockResolvedValueOnce(new Blob([old]))
  expect((await begin(theirs)).found).toMatchObject({ older: undefined, breakdown: { description: 'Edited on a phone' } })
  await expect(begin(newer)).rejects.toThrow('newer version')
  expect(await bytes()).toBe(newer)

  // What the app doesn't know in it would be gone.
  for (const more of [old.replace(/}$/, ',"library":[{"id":"m1","name":"Pivot"}]}'), old.replace('"bpm":96', '"bpm":96,"folder":["Lessons"]')]) {
    expect((await begin(more)).found).toMatchObject({ older: 'moreContent', breakdown: { title: 'Routine' } })
    expect([await bytes(), upload.mock.calls.length]).toEqual([more, 0])
  }

  // Somebody put that there after the draft was typed, in either format. So it competes, although the Breakdown is as it was.
  const waiting = driveDraft()
  for (const version of [1, 2]) {
    const added = old.replace('"schemaVersion":1', '"schemaVersion":' + version).replace(/}$/, ',"library":[{"id":"m1","name":"Pivot"}]}')
    entries.set(waiting.key.replace('ana', 'owner').replace('routine', file.id), waiting.raw)
    // As after a reload of the tab that typed it, so nobody is asked before it is saved.
    noteWritten('owner', file.id, true)
    const { found, sync, target, lease } = await begin(added)
    sync.start(target, forever, found, lease)
    await nextTick()
    await pass(5000)
    expect([sync.conflict.value, sync.breakdown.value!.title, await bytes(), upload.mock.calls.length], String(version))
      .toEqual([true, 'Typed before the update', added, 0])
    sync.relinquish()
    noteWritten('owner', file.id, false)
    entries.clear()
  }

  // The lease says that nobody else is editing. Without it nothing is sent.
  expect((await begin(old, undefined, false)).found.older).toBe('otherTab')
  expect(upload).not.toHaveBeenCalled()

  // An edit in the stored draft goes on from the upgraded document, but not from one that was edited there.
  const stored = driveDraft()
  const key = stored.key.replace('ana', 'owner').replace('routine', file.id)
  for (const [text, changed] of [[old, false], [old, true]] as const) {
    entries.set(key, stored.raw)
    const { found, sync, target, lease } = await begin(text)
    expect(found.older).toBeUndefined()
    if (changed) await put(upgradedText.replace('For Friday', 'Edited on a phone'))
    sync.start(target, forever, changed ? await openDocument(drive, file, forever) : found, lease)
    if (!changed) sync.recover()
    expect([sync.conflict.value, sync.breakdown.value!.title], String(changed)).toEqual([changed, 'Typed before the update'])
    await sync.save()
    expect(JSON.parse(await bytes()).plans[0], String(changed)).toMatchObject(changed
      ? { title: 'Routine', description: 'Edited on a phone' } : { title: 'Typed before the update', description: 'For Friday' })
    sync.relinquish()
    entries.clear()
  }
  // Its base can't be told from an edit afterwards if other bytes than the app's were there. So that waits.
  entries.set(key, stored.raw)
  const byHand = JSON.stringify(JSON.parse(old), null, 2)
  expect((await begin(byHand)).found.older).toBe('draft')
  expect(await bytes()).toBe(byHand)
  // A draft of a later version stays too.
  const later = JSON.stringify({ ...JSON.parse(stored.raw), draftVersion: 2 })
  entries.set(key, later)
  const { found, sync, target, lease } = await begin(old)
  sync.start(target, forever, found, lease)
  sync.breakdown.value!.title = 'Typed now'
  await nextTick()
  expect(entries.get(key)).toBe(later)
  sync.relinquish()
  entries.clear()

  // An upgrade that got no answer lands after all, on top of what was saved since. That comes back.
  let arrive = () => Promise.resolve({})
  const { found: unanswered, sync: editor, target: here, lease: mine } = await begin(old, () => {
    upload.mockImplementationOnce(async ({ data }) => {
      const bytesSent = await data.text()
      arrive = () => put(bytesSent)
      throw new ConnectionLost()
    })
  })
  expect([unanswered.older, await bytes()]).toEqual(['failed', old])
  editor.start(here, forever, unanswered, mine)
  await nextTick()
  editor.breakdown.value!.title = 'Typed after it'
  await nextTick()
  await editor.save()
  expect(JSON.parse(await bytes())).toMatchObject({ schemaVersion: 2, plans: [{ title: 'Typed after it' }] })
  await arrive()
  await editor.refresh()
  expect([editor.rescued.value, editor.breakdown.value!.title, drafts()]).toEqual([1, 'Routine', ['Typed after it']])
})
