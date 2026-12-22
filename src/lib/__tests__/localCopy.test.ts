import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toRaw } from 'vue'
import { FakeDrive } from './fakeDrive'
import { makeBreakdown, makePattern } from '../seed'
import { exportBackup, exportBreakdown, parseImport } from '../transfer'
import type { Breakdown } from '../types'

const db = vi.hoisted(() => new Map<string, unknown>())
const setMany = vi.hoisted(() => vi.fn())
const update = vi.hoisted(() => vi.fn())
vi.mock('idb-keyval', () => ({
  createStore: () => db,
  getMany: async (keys: string[]) => keys.map(key => structuredClone(db.get(key))),
  setMany,
  update,
}))
beforeEach(() => {
  // An earlier test's autosave must not write into this one.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  db.clear()
  setMany.mockReset().mockImplementation(async (pairs: [string, unknown][]) => pairs.forEach(([key, value]) => db.set(key, value)))
  update.mockReset().mockImplementation(async (key: string, change: (value: unknown) => unknown) => { db.set(key, change(db.get(key))) })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: vi.fn() }))
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  vi.resetModules()
  const store = await import('../../composables/store')
  const { saveLocally } = await import('../../composables/localCopy')
  const { getLocalVideo } = await import('../../composables/localVideos')
  const { readCopySource } = await import('../driveCopy')
  await store.loadStore()
  const drive = new FakeDrive('student')
  const controller = new AbortController()
  const { signal } = controller
  const target = { drive, account: await drive.account(), signal }
  const plan = makeBreakdown({
    title: 'Feedback', song: 'Song', bpm: 88, video: { kind: 'drive', id: 'clip' },
    patterns: [makePattern({ title: 'Turn', notes: 'Step', leaders: 'Left', followers: 'Right', timestamp: 1.5 })],
  })
  const clip = await drive.upload({ id: 'clip', create: { parent: 'teacher', name: 'Class.mp4' }, data: new Blob(['recording'], { type: 'video/mp4' }) }, signal)
  await drive.upload({ id: 'doc', create: { parent: 'teacher', name: 'Feedback.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(plan))], { type: 'application/json' }) }, signal)
  const before = structuredClone(drive.files)
  const read = () => readCopySource(drive, { id: 'doc' }, signal)
  const stored = () => (db.get('plans') as Breakdown[])
  return { ...store, saveLocally, getLocalVideo, drive, controller, signal, target, plan, clip, before, read, stored }
}

it('stores an editable copy that plays after the grant ends and still exports as before', async () => {
  const { saveLocally, getLocalVideo, state, target, read, signal, controller, plan, drive, before, stored } = await setup()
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
  const [, imported] = parseImport(JSON.parse(JSON.stringify(exportBackup(state.breakdowns, [])))).breakdowns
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
  const { saveLocally, state, target, read, signal, stored } = await setup()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  setMany.mockRejectedValueOnce(new Error('Full'))
  await expect(saveLocally(target, await read(), 'download', signal, vi.fn())).rejects.toThrow('could not store')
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

it('a failed copy stays gone after a reload, even when the page was hidden mid-write', async () => {
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
    removeItem: (key: string) => { items.delete(key) },
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { saveLocally, createBreakdown, target, read, signal } = await setup()
  createBreakdown({ title: 'Unsaved work' })
  const source = await read()
  let fail!: (error: Error) => void
  setMany.mockClear()
  setMany.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject })).mockRejectedValue(new Error('Full'))
  const saving = expect(saveLocally(target, source, 'none', signal, vi.fn())).rejects.toThrow('could not store')
  await vi.waitFor(() => expect(setMany).toHaveBeenCalled())
  window.dispatchEvent(new Event('pagehide'))
  fail(new Error('Full'))
  await saving
  setMany.mockImplementation(async (pairs: [string, unknown][]) => pairs.forEach(([key, value]) => db.set(key, value)))
  vi.resetModules()
  const reloaded = await import('../../composables/store')
  await reloaded.loadStore()
  expect(reloaded.state.breakdowns.map(item => item.title)).toEqual(['Unsaved work'])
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

/** localStorage that survives a reload, and IndexedDB writes the test can hold back. */
async function hideDuringSave(full = false) {
  const items = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (full) throw new Error('Full')
      items.set(key, value)
    },
    removeItem: (key: string) => { items.delete(key) },
  })
  const context = await setup()
  const other = context.createBreakdown({ title: 'other' })
  const source = await context.read()
  const writes: { commit: () => void; fail: () => void }[] = []
  setMany.mockClear()
  setMany.mockImplementation((pairs: [string, unknown][]) => new Promise<void>((resolve, reject) => {
    writes.push({
      commit: () => { pairs.forEach(([key, value]) => db.set(key, value)); resolve() },
      fail: () => reject(new Error('Full')),
    })
  }))
  const saving = context.saveLocally(context.target, source, 'none', context.signal, vi.fn())
  const next = (count: number) => vi.waitFor(() => expect(writes).toHaveLength(count))
  await next(1)
  other.title = 'other, edited'
  window.dispatchEvent(new Event('pagehide'))
  async function reload() {
    setMany.mockImplementation(async (pairs: [string, unknown][]) => pairs.forEach(([key, value]) => db.set(key, value)))
    vi.resetModules()
    const store = await import('../../composables/store')
    await store.loadStore()
    return store.state.breakdowns.map(item => item.title)
  }
  return { saving, writes, next, reload }
}

it('a reported local copy survives an immediate reload after the page was hidden mid-write', async () => {
  const { saving, writes, reload } = await hideDuringSave()
  let saved = false
  void saving.then(() => { saved = true })
  // Commit writes in call order and stop at the moment success is reported.
  await vi.waitFor(() => {
    writes.forEach(write => write.commit())
    expect(saved).toBe(true)
  })
  expect(await reload()).toEqual(['Feedback', 'other, edited'])
})

it('a copy whose last write failed stays gone, and the hidden edits survive', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { saving, writes, next, reload } = await hideDuringSave()
  const failure = expect(saving).rejects.toThrow('could not store')
  writes[0].commit()
  await next(2)
  writes[1].fail()
  await failure
  expect(await reload()).toEqual(['other, edited'])
})

it('needs no second write when the hidden page could not store a Pending Save', async () => {
  const { saving, writes } = await hideDuringSave(true)
  writes[0].commit()
  expect((await saving).title).toBe('Feedback')
})

it('a Breakdown being removed does not come back with a copy stored meanwhile', async () => {
  const { saveLocally, target, read, signal, state, createBreakdown, removeSavedLocal, stored } = await setup()
  const moved = createBreakdown({ title: 'moved to Drive' })
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(400)
    expect(stored()).toHaveLength(1)
  })
  const source = await read()
  let commit = () => {}
  update.mockImplementationOnce((key: string, change: (value: unknown) => unknown) => new Promise<void>(resolve => {
    commit = () => { db.set(key, change(db.get(key))); resolve() }
  }))
  const removing = removeSavedLocal(moved, structuredClone(toRaw(moved)), () => true)
  await vi.waitFor(() => expect(update).toHaveBeenCalled())
  setMany.mockClear()
  const saving = saveLocally(target, source, 'none', signal, vi.fn())
  // Like IndexedDB, let a write issued during the removal land after it.
  setMany.mockImplementation(async (pairs: [string, unknown][]) => {
    await vi.waitFor(() => expect(stored()).toHaveLength(0))
    pairs.forEach(([key, value]) => db.set(key, value))
  })
  await new Promise(resolve => setImmediate(resolve))
  commit()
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
  setMany.mockClear()
  setMany.mockImplementationOnce((pairs: [string, unknown][]) => new Promise<void>(resolve => {
    release = () => { pairs.forEach(([key, value]) => db.set(key, value)); resolve() }
  }))
  const other = context.createBreakdown({ title: 'other' })
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(400)
    expect(setMany).toHaveBeenCalledTimes(1)
  })
  const cancel = new AbortController()
  const disconnect = new AbortController()
  const saving = context.saveLocally({ ...context.target, signal: disconnect.signal }, source, choice, cancel.signal, vi.fn())
  const settled = saving.then(copy => ({ copy, error: undefined }), error => ({ copy: undefined, error }))
  // Long enough for the download to finish and the copy to join the queue.
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve))
  expect(setMany).toHaveBeenCalledTimes(1)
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
  expect(context.stored().map(item => item.title)).toEqual(['other'])
  expect(context.state.breakdowns.map(item => item.title)).toEqual(['other'])
})

it('a cancel after the copy’s own write began reports the stored copy', async () => {
  const context = await queueBehindAutosave('none')
  let commit = () => {}
  setMany.mockImplementationOnce((pairs: [string, unknown][]) => new Promise<void>(resolve => {
    commit = () => { pairs.forEach(([key, value]) => db.set(key, value)); resolve() }
  }))
  context.release()
  await vi.waitFor(() => expect(setMany).toHaveBeenCalledTimes(2))
  context.cancel.abort()
  commit()
  expect((await context.settled).copy?.title).toBe('Feedback')
  expect(context.stored().map(item => item.title)).toEqual(['Feedback', 'other'])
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
