import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeBreakdown, makePattern } from '../seed'
import { seedBreakdowns } from './legacySample'
import { exportBackup, parseImport } from '../transfer'

const db = vi.hoisted(() => new Map<string, unknown>())
vi.mock('idb-keyval', () => ({
  createStore: () => db,
  getMany: vi.fn(async (keys: string[]) => keys.map(key => structuredClone(db.get(key)))),
  setMany: async (pairs: [string, unknown][]) => pairs.forEach(([key, value]) => db.set(key, value)),
  clear: vi.fn(async () => db.clear()),
}))
const key = 'wcs-sequence-planner:pending'
const storage = {
  getItem: vi.fn((): string | null => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
}
beforeEach(() => {
  db.clear()
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', Object.assign(new EventTarget(), { createElement: vi.fn() }))
  vi.stubGlobal('localStorage', storage)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
async function open() {
  vi.resetModules()
  const store = await import('../../composables/store')
  await store.loadStore()
  return store
}
it('round trips edits, copies, deletion and reset', async () => {
  const store = await open()
  expect(store.state.breakdowns).toEqual([])
  const original = store.createBreakdown()
  original.title = 'Turn'
  store.duplicateBreakdown(original)
  store.deleteBreakdown(original)
  store.addLibraryEntry('My move')
  await vi.advanceTimersByTimeAsync(400)
  const reloaded = await open()
  expect(reloaded.state.breakdowns.map(b => b.title)).toEqual(['Turn (copy)'])
  expect(reloaded.state.library.at(-1)?.name).toBe('My move')
  await reloaded.wipeAllData()
  expect((await open()).state.breakdowns).toEqual([])
})
it('keeps existing samples and intentionally empty libraries', async () => {
  const samples = seedBreakdowns()
  db.set('plans', samples)
  db.set('library', [])
  const store = await open()
  expect(store.state.library).toEqual([])
  expect(store.state.breakdowns[0].id).toBe(samples[0].id)
})
it('recovers pending legacy data, resolves both keys and preserves annotations through backup', async () => {
  db.set('plans', seedBreakdowns())
  const pattern = makePattern({ title: 'Free choice!', leaders: 'Left', followers: 'Right', timestamp: 0 })
  const breakdown = makeBreakdown({ title: 'My turn', patterns: [pattern], video: { kind: 'local', fileName: 'dance.mov' } })
  const library = [{ id: 'move', name: 'Pivot' }]
  storage.getItem.mockReturnValue(JSON.stringify({
    plans: [{ ...breakdown, song: undefined, bpm: undefined, slug: undefined }], library,
  }))
  const store = await open()
  expect(storage.removeItem).toHaveBeenCalledWith(key)
  storage.getItem.mockReturnValue(null)
  const saved = (await open()).findBreakdown(breakdown.id)!
  expect(saved).toMatchObject({ song: '', bpm: null, video: breakdown.video })
  expect(store.findBreakdown('my_turn')?.id).toBe(breakdown.id)
  const imported = parseImport(exportBackup([saved], store.state.library))
  expect(imported.library[0].name).toBe('Pivot')
  expect(imported.breakdowns[0].patterns[0]).toMatchObject({ ...pattern, id: expect.any(String) })
})
it.each(['rejected', 'malformed'])('never persists or resets after a %s read, even on page hide', async failure => {
  const original = failure === 'rejected' ? seedBreakdowns() : 'unexpected'
  db.set('plans', original)
  if (failure === 'rejected') {
    const { getMany } = await import('idb-keyval')
    vi.mocked(getMany).mockRejectedValueOnce(Error('Read failed'))
  }
  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  const store = await open()
  expect(store.saveStatus.value).toBe('error')
  store.createBreakdown()
  window.dispatchEvent(new Event('pagehide'))
  await vi.advanceTimersByTimeAsync(500)
  await expect(store.wipeAllData()).rejects.toThrow()
  expect([...db]).toEqual([['plans', original]])
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(storage.removeItem).not.toHaveBeenCalled()
})

it('checkpoints pending edits synchronously when the page hides', async () => {
  const store = await open()
  store.createBreakdown({ title: 'Last edit' })
  await vi.advanceTimersByTimeAsync(1)
  window.dispatchEvent(new Event('pagehide'))
  expect(storage.setItem).toHaveBeenCalledWith(key, JSON.stringify({
    plans: store.state.breakdowns, library: store.state.library,
  }))
})

it.each(['{', '{"plans":false}', '{"plans":[null],"library":[]}'])('preserves a damaged snapshot for explicit recovery (%s)', async raw => {
  const saved = seedBreakdowns()
  db.set('plans', saved)
  db.set('library', [])
  storage.getItem.mockReturnValue(raw)
  const store = await open()
  expect(store.damagedSave.value?.raw).toBe(raw)
  expect(storage.removeItem).not.toHaveBeenCalled()
  expect(db.get('plans')).toEqual(saved)
  storage.getItem.mockReturnValueOnce('newer save')
  store.damagedSave.value!.discard()
  expect(storage.removeItem).not.toHaveBeenCalled()
  store.damagedSave.value!.discard()
  expect(storage.removeItem).toHaveBeenCalledWith(key)
  storage.getItem.mockReturnValue(null)
  expect((await open()).state.breakdowns[0].id).toBe(saved[0].id)
})

it('keeps Drive identities when resetting local data', async () => {
  const store = await open()
  await store.wipeAllData()
  expect(storage.removeItem.mock.calls).toEqual([[key], ['wcs-sequence-planner:settings']])
})

it('resumes saving when reset fails', async () => {
  const store = await open()
  const { clear } = await import('idb-keyval')
  vi.mocked(clear).mockRejectedValueOnce(Error('Reset failed'))
  await expect(store.wipeAllData()).rejects.toThrow('Reset failed')
  store.createBreakdown({ title: 'After failure' })
  await vi.advanceTimersByTimeAsync(400)
  expect((await open()).state.breakdowns[0].title).toBe('After failure')
})
