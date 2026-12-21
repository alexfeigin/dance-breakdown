import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeBreakdown, makePattern } from '../seed'
import { legacySampleBreakdowns } from './legacySample'
import { exportBackup, parseImport } from '../transfer'

const db = vi.hoisted(() => new Map<string, unknown>())
vi.mock('idb-keyval', () => ({
  createStore: () => db,
  getMany: vi.fn(async (keys: string[]) => keys.map(key => structuredClone(db.get(key)))),
  update: async (key: string, updater: (value: unknown) => unknown) => db.set(key, updater(db.get(key))),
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
  const samples = legacySampleBreakdowns()
  db.set('plans', samples)
  db.set('library', [])
  const store = await open()
  expect(store.state.library).toEqual([])
  expect(store.state.breakdowns[0].id).toBe(samples[0].id)
})
it('recovers pending legacy data, resolves both keys and preserves annotations through backup', async () => {
  db.set('plans', legacySampleBreakdowns())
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
  const original = failure === 'rejected' ? legacySampleBreakdowns() : 'unexpected'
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

it('leaves a pending save from another tab intact during autosave', async () => {
  const store = await open()
  storage.getItem.mockReturnValue(JSON.stringify({ plans: legacySampleBreakdowns(), library: [] }))
  store.createBreakdown({ title: 'This tab' })
  await vi.advanceTimersByTimeAsync(400)
  expect(store.saveStatus.value).toBe('saved')
  expect(storage.removeItem).not.toHaveBeenCalled()
})

it('blocks autosave when stored records are incomplete', async () => {
  db.set('plans', [{ title: 'Incomplete', patterns: [] }])
  vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  expect((await open()).readFailed.value).toBe(true)
  expect(db.has('library')).toBe(false)
})

it('writes a pending save synchronously when the page hides', async () => {
  const store = await open()
  store.createBreakdown({ title: 'Last edit' })
  await vi.advanceTimersByTimeAsync(1)
  window.dispatchEvent(new Event('pagehide'))
  expect(storage.setItem).toHaveBeenCalledWith(key, JSON.stringify({
    plans: store.state.breakdowns, library: store.state.library,
  }))
})

it.each([
  '{',
  '{"plans":false}',
  '{"plans":[null],"library":[]}',
  '{"plans":[{"title":"Incomplete","patterns":[]}],"library":[]}',
])('preserves a damaged snapshot for explicit recovery (%s)', async raw => {
  const saved = legacySampleBreakdowns()
  db.set('plans', saved)
  db.set('library', [])
  storage.getItem.mockReturnValue(raw)
  const store = await open()
  expect(store.pendingSaveRecovery.value?.raw).toBe(raw)
  expect(storage.removeItem).not.toHaveBeenCalled()
  expect(db.get('plans')).toEqual(saved)
  storage.getItem.mockReturnValueOnce('newer save')
  store.discardDamagedPendingSave()
  expect(storage.removeItem).not.toHaveBeenCalled()
  store.discardDamagedPendingSave()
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
  expect(store.saveStatus.value).toBe('saving')
  store.createBreakdown({ title: 'After failure' })
  await vi.advanceTimersByTimeAsync(400)
  expect((await open()).state.breakdowns[0].title).toBe('After failure')
})

it('offers a portable pending backup without writes when IndexedDB rejects the read', async () => {
  const annotations = { title: 'Pivot', timestamp: 0, notes: 'Pause', leaders: 'Left', followers: 'Right' }
  const breakdown = makeBreakdown({ title: 'Latest', patterns: [makePattern(annotations)] })
  const library = [{ id: 'move', name: 'Turn' }]
  const raw = JSON.stringify({ plans: [breakdown], library })
  storage.getItem.mockReturnValue(raw)
  const { getMany } = await import('idb-keyval')
  const failure = Error('Unavailable')
  vi.mocked(getMany).mockRejectedValueOnce(failure)
  const log = vi.spyOn(console, 'error').mockImplementationOnce(() => {})
  const store = await open()
  expect(store.readFailed.value).toBe(true)
  expect(log).toHaveBeenCalledWith('Loading failed', failure)
  const data = store.pendingSaveRecovery.value!.data!
  const imported = parseImport(exportBackup(data.breakdowns, data.library))
  expect(imported.breakdowns[0].title).toBe('Latest')
  expect(imported.breakdowns[0].patterns[0]).toMatchObject(annotations)
  expect(imported.library[0].name).toBe('Turn')
  store.discardDamagedPendingSave()
  await expect(store.wipeAllData()).rejects.toThrow()
  window.dispatchEvent(new Event('pagehide'))
  await vi.advanceTimersByTimeAsync(500)
  expect(db.size).toBe(0)
  expect(storage.setItem).not.toHaveBeenCalled()
  expect(storage.removeItem).not.toHaveBeenCalled()
  expect((await open()).state.breakdowns[0].id).toBe(breakdown.id)
})

it('restores the current local data if reset clears IndexedDB but removing preferences fails', async () => {
  const store = await open()
  store.createBreakdown({ title: 'Keep this' })
  store.addLibraryEntry('Keep this move')
  await vi.advanceTimersByTimeAsync(400)
  storage.removeItem.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw Error('Denied') })
  await expect(store.wipeAllData()).rejects.toThrow('Denied')
  expect(db.size).toBe(0)
  expect(store.saveStatus.value).toBe('saving')
  await vi.advanceTimersByTimeAsync(400)
  expect(store.saveStatus.value).toBe('saved')
  const reloaded = await open()
  expect(reloaded.state.breakdowns[0].title).toBe('Keep this')
  expect(reloaded.state.library.at(-1)?.name).toBe('Keep this move')
})

it.each(['edit', 'other tab', 'pending', 'expired', 'success'])('conditionally removes a confirmed Drive revision after %s', async outcome => {
  const store = await open()
  const plan = store.createBreakdown({ title: 'Original' })
  await vi.advanceTimersByTimeAsync(400)
  const saved = JSON.parse(JSON.stringify(plan))
  if (outcome === 'edit') plan.title = 'Newer'
  if (outcome === 'other tab') db.set('plans', [{ ...saved, title: 'Other' }])
  if (outcome === 'pending') storage.getItem.mockReturnValue('newer pending data')
  expect(await store.removeSavedLocal(plan, saved, () => outcome !== 'expired')).toBe(outcome === 'success')
  await vi.advanceTimersByTimeAsync(400)
  expect(store.state.breakdowns).toHaveLength(outcome === 'success' ? 0 : 1)
  expect(db.get('plans')).toEqual(outcome === 'success' ? [] : [{ ...saved, title: outcome === 'other tab' ? 'Other' : plan.title }])
})
