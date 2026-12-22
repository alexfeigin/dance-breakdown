import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FakeDrive } from './fakeDrive'
import { makeBreakdown, makePattern } from '../seed'
import { exportBackup, exportBreakdown, parseImport } from '../transfer'
import type { Breakdown } from '../types'

const db = vi.hoisted(() => new Map<string, unknown>())
const setMany = vi.hoisted(() => vi.fn())
vi.mock('idb-keyval', () => ({
  createStore: () => db,
  getMany: async (keys: string[]) => keys.map(key => structuredClone(db.get(key))),
  setMany,
}))
beforeEach(() => {
  db.clear()
  setMany.mockReset().mockImplementation(async (pairs: [string, unknown][]) => pairs.forEach(([key, value]) => db.set(key, value)))
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: vi.fn() }))
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() })
})
afterEach(() => { vi.unstubAllGlobals() })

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
