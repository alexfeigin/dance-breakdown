import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeBreakdown, makePattern } from '../seed'
import { exportBackup, exportBreakdown, parseImport } from '../transfer'
import type { LocalFolder } from '../folders'

vi.mock('../kv', () => import('./fakeKv'))
const kv = await import('./fakeKv')
const { db, storedBreakdowns } = kv
let storage: ReturnType<typeof kv.fakeStorage>
beforeEach(() => {
  kv.resetKv()
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', undefined)
  storage = kv.fakeStorage()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A tab is its own copy of the app over shared storage. */
async function open() {
  vi.resetModules()
  vi.doMock('../kv', () => kv)
  const page = kv.fakePage()
  const store = await import('../../composables/store')
  const { flashMessage } = await import('../../composables/flash')
  await store.loadStore()
  return {
    ...store, page, flashMessage,
    find: (id: string) => store.state.breakdowns.find(item => item.id === id)!,
    /** Every folder, as a tree of paths. */
    folders(parent: string[] = []): string[][] {
      return store.foldersIn(parent).flatMap(path => [path, ...this.folders(path)])
    },
    async look() {
      page.show()
      await settle()
    },
  }
}
const settle = () => vi.advanceTimersByTimeAsync(400)
const lesson = (title = 'Turn') => makeBreakdown({ title, patterns: [makePattern({ title: 'A', timestamp: 1 })] })

it('creates a folder, moves a Breakdown in and out, and keeps all of it across reloads', async () => {
  const plan = { ...lesson(), slug: 'turn' }
  db.set('plans', [plan])
  let tab = await open()
  tab.createFolder([], 'Lessons')
  tab.createFolder(['Lessons'], 'Spring/Summer')
  await settle()
  tab = await open()
  expect(tab.folders()).toEqual([['Lessons'], ['Lessons', 'Spring/Summer']])
  tab.moveBreakdown(tab.find(plan.id), ['Lessons', 'Spring/Summer'])
  await settle()
  tab = await open()
  // Its address, content and time of the last edit are as before.
  expect(tab.find(plan.id)).toEqual({ ...plan, folder: ['Lessons', 'Spring/Summer'] })
  expect(tab.findBreakdown('turn')?.id).toBe(plan.id)
  tab.moveBreakdown(tab.find(plan.id), [])
  await settle()
  tab = await open()
  expect(tab.find(plan.id)).toEqual(plan)
  expect(tab.folders()).toEqual([['Lessons'], ['Lessons', 'Spring/Summer']])
})

it('keeps a folder when its last Breakdown is deleted', async () => {
  const tab = await open()
  // Only the Breakdown names it, as for a copy that was just saved from Drive.
  const plan = tab.createBreakdown({ title: 'Turn', folder: ['Lessons'] })
  await settle()
  tab.deleteBreakdown(plan)
  await settle()
  expect((await open()).folders()).toEqual([['Lessons']])
})

it('refuses a second folder with the same name, whatever its capitals', async () => {
  const tab = await open()
  tab.createFolder([], 'Lessons')
  expect(() => tab.createFolder([], ' lessons ')).toThrow('already a folder')
  tab.createFolder(['Lessons'], 'Lessons')
  expect(() => tab.moveFolder(['Lessons', 'Lessons'], [])).toThrow('already a folder')
  expect(() => tab.moveFolder(['Lessons'], ['Lessons', 'Lessons'])).toThrow('outside')
  expect(tab.folders()).toEqual([['Lessons'], ['Lessons', 'Lessons']])
})

it('moves a folder with everything in it', async () => {
  const tab = await open()
  const plan = tab.createBreakdown({ title: 'Turn', folder: ['Lessons', 'Footwork', 'Basics'] })
  tab.createFolder(['Lessons', 'Footwork'], 'Empty')
  tab.createFolder([], 'Archive')
  tab.moveFolder(['Lessons', 'Footwork'], ['Archive'])
  await settle()
  const again = await open()
  expect(again.find(plan.id).folder).toEqual(['Archive', 'Footwork', 'Basics'])
  expect(again.folders()).toEqual([['Archive'], ['Archive', 'Footwork'], ['Archive', 'Footwork', 'Basics'], ['Archive', 'Footwork', 'Empty'], ['Lessons']])
})

it.each(['the move', 'the edit'])('combines a move with an edit in another tab, when %s is stored first', async first => {
  const plan = lesson()
  db.set('plans', [plan])
  const mover = await open()
  const editor = await open()
  const steps = [
    () => mover.moveBreakdown(mover.find(plan.id), ['Lessons']),
    () => { editor.find(plan.id).patterns[0].notes = 'Slower' },
  ]
  // Neither tab hears of the other's save before its own.
  for (const step of first === 'the move' ? steps : steps.reverse()) {
    step()
    await settle()
  }
  await mover.look()
  await editor.look()
  expect(storedBreakdowns()).toHaveLength(1)
  for (const tab of [mover, editor]) {
    expect(tab.find(plan.id)).toMatchObject({ folder: ['Lessons'], patterns: [{ notes: 'Slower' }] })
    expect(tab.flashMessage.value).toBe('')
  }
})

it('one folder results when two tabs create the same one', async () => {
  const a = await open()
  const b = await open()
  a.createFolder([], 'Lessons')
  b.createFolder([], 'lessons')
  await settle()
  await a.look()
  await b.look()
  expect([a.folders(), b.folders()]).toEqual([[['Lessons']], [['Lessons']]])
  expect([...db.keys()].filter(key => key.startsWith('folder:'))).toHaveLength(1)
})

it('an edit from a tab with an older version leaves the folder alone and restores nothing deleted', async () => {
  const [plan, deleted] = [lesson(), lesson('Deleted')]
  db.set('plans', [plan, deleted])
  const tab = await open()
  tab.moveBreakdown(tab.find(plan.id), ['Lessons'])
  tab.deleteBreakdown(tab.find(deleted.id))
  await settle()
  db.set('plans', [{ ...plan, title: 'Edited there', updatedAt: plan.updatedAt + 1 }, deleted])
  const again = await open()
  expect(again.state.breakdowns.every(item => item.folder?.[0] === 'Lessons')).toBe(true)
  expect(again.state.breakdowns.some(item => item.title.startsWith('Edited there'))).toBe(true)
  expect(again.state.breakdowns.some(item => item.title === 'Deleted')).toBe(false)
})

it('recovers folders and moves from a Pending Save, and reads one from before folders', async () => {
  const plan = lesson()
  db.set('plans', [plan])
  const tab = await open()
  tab.createFolder([], 'Empty')
  tab.moveBreakdown(tab.find(plan.id), ['Lessons'])
  await Promise.resolve()
  tab.page.hide()
  kv.crash()
  expect(storedBreakdowns()[0].folder).toBeUndefined()
  const again = await open()
  expect(again.folders()).toEqual([['Empty'], ['Lessons']])
  expect(again.find(plan.id).folder).toEqual(['Lessons'])

  again.find(plan.id).title = 'Later'
  await Promise.resolve()
  again.page.hide()
  kv.crash()
  const [key] = kv.pendingKeys(storage.items)
  const { folders: _, changes, kept, ...pending } = JSON.parse(storage.items.get(key)!)
  storage.items.set(key, JSON.stringify({
    ...pending, changes: { ...changes, folders: undefined }, kept: { ...kept, folders: undefined },
  }))
  const last = await open()
  expect(last.readFailed.value).toBe(false)
  expect(last.find(plan.id)).toMatchObject({ title: 'Later', folder: ['Lessons'] })
  expect(last.folders()).toEqual([['Empty'], ['Lessons']])
})

it('offers folders in the backup when IndexedDB cannot be read', async () => {
  const tab = await open()
  tab.createFolder([], 'Empty')
  await settle()
  tab.createFolder([], 'New')
  await Promise.resolve()
  tab.page.hide()
  kv.crash()
  kv.read.mockRejectedValueOnce(Error('Unavailable'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { data } = (await open()).pendingSaveRecovery.value!
  expect(data!.folders.map(folder => folder.path)).toEqual([['Empty'], ['New']])
})

it('backs up paths and empty folders, and opens old or damaged backups at the top level', async () => {
  const tab = await open()
  tab.moveBreakdown(tab.createBreakdown({ title: 'Turn' }), ['Lessons', 'Spring/Summer'])
  tab.createFolder([], 'Empty')
  const { breakdowns, library, folders } = tab.state
  const backup = JSON.parse(JSON.stringify(exportBackup(breakdowns, library, folders as LocalFolder[])))
  expect(JSON.stringify(exportBreakdown(breakdowns[0]))).not.toContain('Lessons')

  await tab.wipeAllData()
  const fresh = await open()
  expect(fresh.folders()).toEqual([])
  // One that is here already is reused.
  fresh.createFolder([], 'lessons')
  fresh.applyImport(parseImport(backup))
  expect(fresh.folders()).toEqual([['Empty'], ['lessons'], ['lessons', 'Spring/Summer']])
  expect(fresh.state.breakdowns[0].folder).toEqual(['lessons', 'Spring/Summer'])

  delete backup.folders
  for (const folder of [undefined, 'Lessons', [1], ['']]) {
    fresh.applyImport(parseImport({ ...backup, plans: [{ ...backup.plans[0], folder }] }))
    expect(fresh.state.breakdowns[0]).toMatchObject({ title: 'Turn' })
    expect(fresh.state.breakdowns[0].folder).toBeUndefined()
  }
})

it('stores a copy from Drive in the folder it had there, reusing one from this browser', async () => {
  const tab = await open()
  tab.createFolder([], 'lessons')
  const copy = await tab.addLocalCopy(makeBreakdown({ title: 'Turn', folder: ['Lessons', 'Footwork'] }), new AbortController().signal)
  await settle()
  expect(copy.folder).toEqual(['lessons', 'Footwork'])
  expect((await open()).folders()).toEqual([['lessons'], ['lessons', 'Footwork']])
})

describe('a folder that came with a copy from Drive, before anything else is saved', () => {
  async function copied(elsewhere = false) {
    const tab = await open()
    if (elsewhere) {
      const other = await open()
      other.createFolder([], 'Workshop')
      await settle()
      tab.page.use()
    }
    const copy = await tab.addLocalCopy(makeBreakdown({ title: 'Turn', folder: ['Workshop', 'Day 1'] }), new AbortController().signal)
    kv.commit.mockClear()
    await settle()
    // Learning of the folders is not an edit.
    expect(kv.commit).not.toHaveBeenCalled()
    return { tab, copy }
  }

  it.each([false, true])('moves without leaving an empty one behind (another tab had made it: %s)', async elsewhere => {
    const { tab } = await copied(elsewhere)
    tab.createFolder([], 'Archive')
    tab.moveFolder(['Workshop'], ['Archive'])
    await settle()
    const moved = [['Archive'], ['Archive', 'Workshop'], ['Archive', 'Workshop', 'Day 1']]
    expect(tab.folders()).toEqual(moved)
    expect((await open()).folders()).toEqual(moved)
  })

  it('stays on screen and in a backup when the copy is saved to Drive again', async () => {
    const { tab, copy } = await copied()
    expect(await tab.removeSavedLocal(copy, JSON.parse(JSON.stringify(copy)), () => true)).toBe(true)
    expect(tab.folders()).toEqual([['Workshop'], ['Workshop', 'Day 1']])
    expect(exportBackup([], [], tab.state.folders as LocalFolder[]).folders).toEqual([['Workshop'], ['Workshop', 'Day 1']])
  })
})

it('duplicates into the same folder', async () => {
  const tab = await open()
  const plan = tab.createBreakdown({ title: 'Turn', folder: ['Lessons'] })
  expect(tab.duplicateBreakdown(plan).folder).toEqual(['Lessons'])
})
