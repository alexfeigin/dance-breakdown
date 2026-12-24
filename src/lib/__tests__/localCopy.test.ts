import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRaw } from 'vue'
import { FakeDrive } from './fakeDrive'
import { makeBreakdown, makePattern } from '../seed'
import { exportBackup, exportBreakdown, parseImport } from '../transfer'

vi.mock('../kv', () => import('./fakeKv'))
const kv = await import('./fakeKv')
const { commit, storedBreakdowns: stored } = kv
let page: ReturnType<typeof kv.fakePage>
beforeEach(() => {
  // An earlier test's autosave must not write into this one.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  kv.resetKv()
  vi.stubGlobal('BroadcastChannel', undefined)
  kv.fakeStorage()
  page = kv.fakePage()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  vi.resetModules()
  vi.doMock('../kv', () => kv)
  const store = await import('../../composables/store')
  const { saveLocally } = await import('../../composables/localCopy')
  const { getLocalVideo } = await import('../../composables/localVideos')
  const { readCopySource } = await import('../driveCopy')
  await store.loadStore()
  const drive = new FakeDrive('student')
  const controller = new AbortController()
  const { signal } = controller
  const breakdowns = drive.seedFolder('workspace', 'Breakdowns', true)
  const target = { drive, account: await drive.account(), signal, breakdowns }
  const plan = makeBreakdown({
    title: 'Feedback', song: 'Song', bpm: 88, video: { kind: 'drive', id: 'clip' },
    patterns: [makePattern({ title: 'Turn', notes: 'Step', leaders: 'Left', followers: 'Right', timestamp: 1.5 })],
  })
  const clip = await drive.upload({ id: 'clip', create: { parent: 'teacher', name: 'Class.mp4' }, data: new Blob(['recording'], { type: 'video/mp4' }) }, signal)
  await drive.upload({ id: 'doc', create: { parent: 'teacher', name: 'Feedback.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) }, signal)
  // The teacher's, in a folder this account can't see.
  drive.files.find(file => file.id === 'doc')!.ownedByMe = false
  const before = structuredClone(drive.files)
  const read = () => readCopySource(drive, { id: 'doc' }, signal)
  return { ...store, saveLocally, getLocalVideo, drive, controller, signal, target, plan, clip, before, read }
}

it('stores an editable copy that plays after the grant ends and still exports as before', async () => {
  const { saveLocally, getLocalVideo, state, target, read, signal, controller, plan, drive, before } = await setup()
  const first = await saveLocally(target, await read(), 'download', signal, vi.fn())
  const second = await saveLocally(target, await read(), 'download', signal, vi.fn())
  expect([first.slug, second.slug]).toEqual(['Feedback', 'Feedback_2'])
  expect(first.video).toEqual({ kind: 'local', fileName: 'Class.mp4' })
  expect(first.patterns).toEqual([{ ...plan.patterns[0], id: expect.any(String) }])
  expect(first.patterns[0].id).not.toBe(plan.patterns[0].id)
  expect(stored().map(item => item.id)).toEqual([second.id, first.id])
  controller.abort()
  expect(await getLocalVideo(first.id)!.file.text()).toBe('recording')
  expect(getLocalVideo(first.id)!.file).toMatchObject({ name: 'Class.mp4', type: 'video/mp4' })
  first.patterns[0].notes = 'Mine'
  expect(second.patterns[0].notes).toBe('Step')
  expect(drive.files).toEqual(before)
  const [, imported] = parseImport(JSON.parse(JSON.stringify(exportBackup(state.breakdowns, [], [])))).breakdowns
  expect(imported).toMatchObject({ slug: 'Feedback', video: { fileName: 'Class.mp4' }, patterns: [{ notes: 'Mine', timestamp: 1.5 }] })
})

it('keeps nothing after a failed download, and goes without the video only when asked', async () => {
  const { saveLocally, state, target, read, signal, drive, clip } = await setup()
  const source = await read()
  vi.spyOn(drive, 'media').mockRejectedValueOnce(new Error('Connection lost'))
  await expect(saveLocally(target, source, 'download', signal, vi.fn())).rejects.toThrow('Connection lost')
  clip.capabilities = {}
  await expect(saveLocally(target, source, 'download', signal, vi.fn())).rejects.toThrow('download this video')
  await expect(saveLocally(target, source, 'reuse', signal, vi.fn())).rejects.toThrow()
  expect(state.breakdowns).toEqual([])
  const copy = await saveLocally(target, source, 'none', signal, vi.fn())
  expect(copy.video).toBeNull()
  expect(copy.patterns[0].timestamp).toBe(1.5)
})

it('reports a failed browser write, leaves no copy and retries without a duplicate', async () => {
  const { saveLocally, state, target, read, signal } = await setup()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const source = await read()
  commit.mockRejectedValueOnce(new Error('Full'))
  await expect(saveLocally(target, source, 'download', signal, vi.fn())).rejects.toThrow('could not store')
  expect(state.breakdowns).toEqual([])
  await saveLocally(target, await read(), 'download', signal, vi.fn())
  expect(state.breakdowns).toHaveLength(1)
  expect(stored()).toHaveLength(1)
})

it('stops before storing when the account disconnects during the download', async () => {
  const { saveLocally, state, target, read, controller, drive } = await setup()
  const source = await read()
  vi.spyOn(drive, 'media').mockImplementationOnce(async () => {
    controller.abort()
    return new Blob(['recording']).stream()
  })
  await expect(saveLocally(target, source, 'download', new AbortController().signal, vi.fn())).rejects.toThrow()
  expect(state.breakdowns).toEqual([])
})

it('refuses a recording replaced between the confirmation and the download', async () => {
  const { saveLocally, state, target, read, signal, drive, getLocalVideo } = await setup()
  const source = await read()
  const metadata = drive.metadata.bind(drive)
  let reads = 0
  vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
    // The confirmation reads the video first. The download reads it again.
    if (ref.id === 'clip' && ++reads === 2) await drive.upload({ id: 'clip', data: new Blob(['different recording'], { type: 'video/mp4' }) }, signal)
    return metadata(ref)
  })
  const failure = await saveLocally(target, source, 'download', signal, vi.fn()).catch(error => error)
  expect(failure.message).toMatch('changed in Drive')
  expect(failure.current.video.size).toBe('19')
  expect(state.breakdowns).toEqual([])
  const copy = await saveLocally(target, failure.current, 'download', signal, vi.fn())
  expect(await getLocalVideo(copy.id)!.file.text()).toBe('different recording')
})

async function reload() {
  kv.crash()
  vi.resetModules()
  vi.doMock('../kv', () => kv)
  const store = await import('../../composables/store')
  await store.loadStore()
  return store.state.breakdowns.map(item => item.title).sort()
}

it('a failed copy stays gone after a reload, even when the page was hidden mid-write', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { saveLocally, createBreakdown, target, read, signal } = await setup()
  createBreakdown({ title: 'Unsaved work' })
  const source = await read()
  let fail!: (error: Error) => void
  commit.mockClear()
  commit.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject })).mockRejectedValue(new Error('Full'))
  const saving = expect(saveLocally(target, source, 'none', signal, vi.fn())).rejects.toThrow('could not store')
  await vi.waitFor(() => expect(commit).toHaveBeenCalled())
  page.hide()
  fail(new Error('Full'))
  await saving
  expect(await reload()).toEqual(['Unsaved work'])
})

it('asks again when only the revision shows that the recording changed', async () => {
  const { saveLocally, state, target, read, signal, clip, drive } = await setup()
  Object.assign(clip, { sha256Checksum: undefined, headRevisionId: 'one' })
  const source = await read()
  clip.headRevisionId = 'two'
  drive.contents.set('clip', new Blob(['different'], { type: 'video/mp4' }))
  await expect(saveLocally(target, source, 'download', signal, vi.fn())).rejects.toThrow('changed in Drive')
  expect(state.breakdowns).toEqual([])
})

/** Hold the copy's write while other edits wait, and hide the page. */
async function hideDuringSave(full = false) {
  const context = await setup()
  const { setItem } = localStorage
  if (full) vi.mocked(setItem).mockImplementation(() => { throw new Error('Full') })
  const other = context.createBreakdown({ title: 'other' })
  const source = await context.read()
  const writes: { commit: () => void; fail: () => void }[] = []
  commit.mockClear()
  commit.mockImplementation(() => new Promise<void>((resolve, reject) => {
    writes.push({ commit: resolve, fail: () => reject(new Error('Full')) })
  }))
  const saving = context.saveLocally(context.target, source, 'none', context.signal, vi.fn())
  await vi.waitFor(() => expect(writes).toHaveLength(1))
  other.title = 'other, edited'
  // The edit is noticed before the page hides.
  await new Promise(resolve => setImmediate(resolve))
  page.hide()
  return { saving, writes }
}

it.each([false, true])('a reported local copy survives an immediate reload after the page was hidden mid-write (Pending Save full: %s)', async full => {
  const { saving, writes } = await hideDuringSave(full)
  writes[0].commit()
  expect((await saving).title).toBe('Feedback')
  // The hidden page never finishes its own save. Only the Pending Save has those edits.
  expect(await reload()).toEqual(full ? ['Feedback'] : ['Feedback', 'other, edited'])
})

it('a copy whose write failed stays gone, and the hidden edits survive', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { saving, writes } = await hideDuringSave()
  const failure = expect(saving).rejects.toThrow('could not store')
  writes[0].fail()
  await failure
  expect(await reload()).toEqual(['other, edited'])
})

it('a Breakdown being removed does not come back with a copy stored meanwhile', async () => {
  const { saveLocally, target, read, signal, state, createBreakdown, removeSavedLocal } = await setup()
  const moved = createBreakdown({ title: 'moved to Drive' })
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(400)
    expect(stored()).toHaveLength(1)
  })
  const source = await read()
  let release = () => {}
  commit.mockClear()
  commit.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const removing = removeSavedLocal(moved, structuredClone(toRaw(moved)), () => true)
  await vi.waitFor(() => expect(commit).toHaveBeenCalled())
  const saving = saveLocally(target, source, 'none', signal, vi.fn())
  await new Promise(resolve => setImmediate(resolve))
  release()
  expect(await removing).toBe(true)
  await saving
  expect(state.breakdowns.map(item => item.title)).toEqual(['Feedback'])
  expect(stored().map(item => item.title)).toEqual(['Feedback'])
})

/** Hold an unrelated autosave, and start a copy that has to wait for it. */
async function queueBehindAutosave(choice: 'download' | 'none') {
  const context = await setup()
  const source = await context.read()
  let release = () => {}
  commit.mockClear()
  commit.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const other = context.createBreakdown({ title: 'other' })
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(400)
    expect(commit).toHaveBeenCalledTimes(1)
  })
  const cancel = new AbortController()
  const disconnect = new AbortController()
  const saving = context.saveLocally({ ...context.target, signal: disconnect.signal }, source, choice, cancel.signal, vi.fn())
  const settled = saving.then(copy => ({ copy, error: undefined }), error => ({ copy: undefined, error }))
  // Long enough for the download to finish and the copy to join the queue.
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
  expect(commit).toHaveBeenCalledTimes(1)
  return { ...context, other, cancel, disconnect, settled, release: () => release() }
}

it.each([
  ['cancel', 'download'], ['cancel', 'none'], ['disconnect', 'download'], ['disconnect', 'none'],
] as const)('%s while waiting for another write stores no copy (%s)', async (how, choice) => {
  const context = await queueBehindAutosave(choice)
  context[how].abort()
  context.release()
  const { error } = await context.settled
  expect(error?.name).toBe('AbortError')
  await vi.advanceTimersByTimeAsync(1000)
  expect(stored().map(item => item.title)).toEqual(['other'])
  expect(context.state.breakdowns.map(item => item.title)).toEqual(['other'])
})

it('a cancel after the copy’s own write began reports the stored copy', async () => {
  const context = await queueBehindAutosave('none')
  let finish = () => {}
  commit.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  context.release()
  await vi.waitFor(() => expect(commit).toHaveBeenCalledTimes(2))
  context.cancel.abort()
  finish()
  expect((await context.settled).copy?.title).toBe('Feedback')
  expect(stored().map(item => item.title)).toEqual(['Feedback', 'other'])
})

it('gives a waiting copy a URL that is still free when it is stored', async () => {
  const context = await queueBehindAutosave('none')
  context.setSlug(context.other, 'feedback')
  context.release()
  const { copy } = await context.settled
  expect(copy!.title).toBe('Feedback')
  expect(copy!.slug).toBeTruthy()
  // URLs are compared ignoring case.
  expect(copy!.slug!.toLowerCase()).not.toBe(context.other.slug!.toLowerCase())
})
