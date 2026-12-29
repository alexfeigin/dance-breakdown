import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import type { Breakdown } from '../breakdown/types'
import type { Choice } from '../local/localChoices'
import type { StoredRecord } from '../local/localRecords'
import type { TrashEntry } from '../local/localTrash'
import { recordsPendingSave, storedRecords, tabPendingSave } from '../migration/__tests__/oldFormats'

vi.mock('../kv', () => import('./fakeKv'))
const kv = await import('./fakeKv')
const { db, commit, storedBreakdowns, storedEntries, waitingVersions } = kv
/** Where versions before several tabs could edit left their Pending Save. */
const pendingKey = 'wcs-sequence-planner:pending'
let storage: ReturnType<typeof kv.fakeStorage>

beforeEach(() => {
  kv.resetKv()
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', undefined)
  // Failures that a test causes are logged.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  storage = kv.fakeStorage()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** What an earlier release stored, as records without versions. */
const seedRecords = () => Object.entries(storedRecords(Date.now())).forEach(([key, value]) => db.set(key, value))

/** The entries as they would be without versions, and the versions. Those of records are also in what holds them. */
function apart(entries: Map<string, unknown>) {
  const versions: unknown[] = []
  const rest = JSON.parse(JSON.stringify([...entries].filter(([key]) => key !== 'records')), (_, value) => {
    if (!value || typeof value !== 'object' || !('revision' in value || 'record' in value || 'deletedAt' in value)) return value
    const { version, ...others } = value
    versions.push(version)
    return others
  })
  return [rest, versions]
}

/** A tab is its own copy of the app over shared storage. */
async function open() {
  vi.resetModules()
  vi.doMock('../kv', () => kv)
  const page = kv.fakePage()
  const store = {
    ...await import('../../composables/store'), ...await import('../../composables/localState'),
    ...await import('../../composables/localBreakdowns'), ...await import('../../composables/localFolders'),
    ...await import('../../composables/localUrls'),
  }
  await store.loadStore()
  return {
    ...store, page,
    titles: () => store.state.breakdowns.map(item => item.title),
    names: () => store.state.library.map(item => item.name),
    find: (id: string) => store.state.breakdowns.find(item => item.id === id)!,
    entry: (id: string) => store.state.library.find(item => item.id === id)!,
    /** Every folder, as a tree of paths. */
    folders(parent: string[] = []): string[][] {
      return store.foldersIn(parent).flatMap(path => [path, ...this.folders(path)])
    },
    /** Return to the tab, which reads what others stored. */
    async look() {
      page.show()
      await settle()
    },
  }
}
/** Long enough for an autosave. */
const settle = () => vi.advanceTimersByTimeAsync(400)
const titles = () => storedBreakdowns().map(item => item.title).sort()
const waiting = () => waitingVersions().map(item => item.title).sort()

/** Two tabs showing the same stored data. */
async function pair() {
  const breakdown = makeBreakdown({ title: 'Turn', patterns: [makeSegment({ title: 'A', timestamp: 1 }), makeSegment({ title: 'B' })] })
  const other = makeBreakdown({ title: 'Other' })
  db.set('plans', [breakdown, other])
  db.set('library', [{ id: 'move', name: 'Pivot' }, { id: 'spin', name: 'Spin' }])
  return { a: await open(), b: await open(), breakdown, other }
}

describe('writing', () => {
  it('a failed or damaged read never leads to a write', async () => {
    const cases: Array<{ key: string; value: unknown; fails?: boolean }> = [
      { key: 'plans', value: [makeBreakdown({ title: 'Saved' })], fails: true },
      { key: 'plans', value: 'unexpected' },
      { key: 'plans', value: [{ title: 'No ID', patterns: [] }] },
      { key: 'breakdown:x', value: { revision: 'x', value: { id: 'x' } } },
      // From a later version of the app, or none that ever was.
      ...[2, 0, '1'].flatMap(version => ['records', 'breakdown:kept', 'move:m1', 'folder:id22'].map(key =>
        ({ key, value: { ...storedRecords(0)[key] as object, version } }))),
    ]
    for (const { key, value, fails } of cases) {
      kv.resetKv()
      db.set(key, value)
      const before = structuredClone([...db])
      if (fails) kv.read.mockRejectedValueOnce(Error('Read failed'))
      const tab = await open()
      expect(tab.readFailed.value).toBe(true)
      tab.createBreakdown()
      tab.page.hide()
      await settle()
      await expect(tab.wipeAllData()).rejects.toThrow()
      expect([...db]).toEqual(before)
      expect(storage.items.size).toBe(0)
    }

    kv.resetKv()
    const { key, raw } = recordsPendingSave()
    const later = JSON.stringify({ ...JSON.parse(raw), version: 2 })
    storage.items.set(key, later)
    expect((await open()).readFailed.value).toBe(true)
    expect([[...storage.items], db.size]).toEqual([[[key, later]], 0])
    storage.items.clear()

    // One in the trash, or one that waits for a choice, doesn't keep the app from working. It isn't shown and stays as it is.
    seedRecords()
    const [waits, deleted, folder] = ['choice:id46', 'trash:id10', 'trash:id85'].map(key => db.get(key)) as [Choice, TrashEntry, TrashEntry]
    const odd: Array<[string, unknown]> = [
      ['choice:id46', { ...waits, version: 2 }],
      ['choice:old:kept', { ...waits, version: 1, record: { ...waits.record, version: 2 } }],
      ['trash:id10', { ...deleted, version: 1, breakdowns: [{ ...deleted.breakdowns[0], version: 2 }] }],
      ['trash:id85', { ...folder, version: 1, choices: [{ ...folder.choices![0], version: 2 }] }],
      ['trash:x', { version: 1, id: 'x' }],
      // Under another ID than their own, which is that of an entry above. Nothing that is done with them may reach that one.
      ['trash:mismatch', { ...deleted, deletedAt: 0 }],
      ['choice:mismatch', { ...waits, of: 'nobody', record: { ...waits.record, value: { ...waits.record.value, id: 'nobody' } } }],
    ]
    odd.forEach(([key, value]) => db.set(key, value))
    const tab = await open()
    expect([tab.readFailed.value, tab.waitingVersions.value, tab.localTrash.value]).toEqual([false, [], []])
    tab.find('kept').patterns[0].notes = 'Edited since'
    await settle()
    // An old tab's edit would wait where one of them is.
    db.set('plans', (db.get('plans') as Breakdown[]).map(item => ({ ...item, title: item.title + ', old tab' })))
    await tab.look()
    expect(waiting()).toContain('Basics, old tab')
    const untouched = () => { for (const [key, value] of odd) expect([key, db.get(key)]).toEqual([key, value]) }
    untouched()

    // The same if a later version of the app took over since this tab loaded, whatever is deleted.
    const { id } = await tab.trashLocal(tab.find('kept'))
    const entry = ['trash:' + id, { ...db.get('trash:' + id) as object, version: 2 }] as const
    odd.push([...entry])
    db.set(...entry)
    await expect(tab.deleteLocalForever(id)).rejects.toThrow('wasn’t deleted')
    const [lessons, turn] = ['folder:id33', 'breakdown:id19'].map(key => [key, db.get(key)] as const)
    for (const [key, value] of [lessons, turn]) {
      db.set(key, { ...value as object, version: 2 })
      const all = structuredClone([...db])
      await expect(tab.trashLocal(['Lessons'])).rejects.toThrow('could not store')
      await expect(tab.wipeAllData()).rejects.toThrow('Invalid local data')
      expect([...db]).toEqual(all)
      db.set(key, value)
    }
    await settle()
    storage.items.set(key, later)
    await tab.wipeAllData()
    untouched()
    expect([[...db.keys()].sort(), [...storage.items]]).toEqual([[...odd.map(([key]) => key), 'records'].sort(), [[key, later]]])
  })

  it('a page that is hidden stores its edits at once', async () => {
    const tab = await open()
    tab.createBreakdown({ title: 'Last edit' })
    await nextTick()
    tab.page.hide()
    // Before any promise settles, because the page may be gone by then.
    const [pending] = [...storage.items.values()].map(raw => JSON.parse(raw))
    expect(pending.plans).toMatchObject([{ title: 'Last edit' }])
    await settle()
    expect(titles()).toEqual(['Last edit'])
    expect(storage.items.size).toBe(0)
  })

  it('a reset that fails keeps the data and goes on saving', async () => {
    const { a: tab } = await pair()
    const drive = ['wcs-sequence-planner:drive:folder', 'wcs-sequence-planner:drive:draft:["ana","routine"]']
    drive.forEach(key => storage.items.set(key, 'kept'))
    commit.mockRejectedValueOnce(Error('Reset failed'))
    await expect(tab.wipeAllData()).rejects.toThrow('Reset failed')
    // This time the database is emptied, and only the preferences stay.
    storage.items.set('wcs-sequence-planner:settings', '{}')
    storage.removeItem.mockImplementationOnce(() => { throw Error('Denied') })
    await expect(tab.wipeAllData()).rejects.toThrow('Denied')
    tab.createBreakdown({ title: 'After failure' })
    await settle()
    expect((await open()).titles()).toEqual(['After failure', 'Turn', 'Other'])

    await tab.trashLocal(tab.state.breakdowns[0])
    await tab.wipeAllData()
    expect(titles()).toEqual([])
    expect((await open()).localTrash.value).toEqual([])
    // What Google Drive needs belongs to the account, not to the data on this browser.
    expect([...storage.items.keys()]).toEqual(drive)
  })

  it('writes everything again if storage was emptied under an open tab', async () => {
    const { a, breakdown } = await pair()
    db.clear()
    a.find(breakdown.id).title = 'Still here'
    await settle()
    expect(titles()).toEqual(['Other', 'Still here'])
    expect((await open()).names()).toEqual(['Pivot', 'Spin'])
  })

  it('what is typed or undone while an edit is being stored is kept', async () => {
    const { a: typing, breakdown } = await pair()
    let stored = () => {}
    commit.mockImplementationOnce(() => new Promise<void>(resolve => { stored = resolve }))
    typing.find(breakdown.id).patterns[0].notes = 'One'
    await settle()
    typing.find(breakdown.id).patterns[0].notes = 'One two'
    await vi.advanceTimersByTimeAsync(1)
    stored()
    await settle()
    expect(storedBreakdowns().find(item => item.id === breakdown.id)!.patterns[0].notes).toBe('One two')

    // One that failed is tried again without another edit. Until then it is at least in a Pending Save.
    commit.mockRejectedValueOnce(Error('Full')).mockRejectedValueOnce(Error('Full'))
    typing.find(breakdown.id).patterns[0].notes = 'One two three'
    await settle()
    expect([typing.saveStatus.value, typing.keptAside.value, storage.items.size]).toEqual(['error', true, 1])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(typing.saveStatus.value).toBe('saved')
    expect(storedBreakdowns().find(item => item.id === breakdown.id)!.patterns[0].notes).toBe('One two three')

    // An undo also survives a crash, whether or not the edit was stored.
    for (const outcome of ['commits', 'is aborted']) {
      kv.resetKv()
      storage.items.clear()
      const { a } = await pair()
      let finish = () => {}
      commit.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
        finish = outcome === 'commits' ? resolve : () => reject(Error('Aborted'))
      }))
      a.entry('move').name = 'Intermediate'
      await settle()
      a.entry('move').name = 'Pivot'
      await nextTick()
      commit.mockImplementationOnce(() => new Promise<void>(() => {}))
      a.page.hide()
      finish()
      await vi.advanceTimersByTimeAsync(1)
      expect(storedEntries()[0].name).toBe(outcome === 'commits' ? 'Intermediate' : 'Pivot')
      kv.crash()
      expect((await open()).names()).toEqual(['Pivot', 'Spin'])
    }
  })
})

describe('Pending Save', () => {
  it('a damaged Pending Save stays until the user discards that one', async () => {
    db.set('plans', [makeBreakdown({ title: 'Saved' })])
    for (const raw of ['{', '{"plans":false}', '{"plans":[null],"library":[]}', '{"plans":[{"title":"Incomplete","patterns":[]}],"library":[]}']) {
      storage.items.set(pendingKey, raw)
      const tab = await open()
      expect(tab.pendingSaveRecovery.value?.raw).toBe(raw)
      storage.items.set(pendingKey, 'from another tab since')
      tab.discardDamagedPendingSave()
      expect(storage.items.get(pendingKey)).toBe('from another tab since')
      storage.items.set(pendingKey, raw)
      tab.discardDamagedPendingSave()
      expect(storage.items.size).toBe(0)
      expect((await open()).titles()).toEqual(['Saved'])
    }
  })

  it('recovers the edits of two tabs that closed together', async () => {
    const { a, b, breakdown, other } = await pair()
    a.find(breakdown.id).title = 'From A'
    a.createFolder([], 'Lessons')
    await b.trashLocal(b.find(breakdown.id))
    b.moveBreakdown(b.find(other.id), ['Workshop'])
    b.createBreakdown({ title: 'From B' })
    await nextTick()
    a.page.hide()
    b.page.hide()
    kv.crash()
    const recovered = await open()
    // An edit is worth more than a deletion.
    expect(recovered.titles().sort()).toEqual(['From A', 'From B', 'Other'])
    expect(recovered.localTrash.value).toEqual([])
    expect(recovered.find(other.id).folder).toEqual(['Workshop'])
    expect(recovered.folders()).toEqual([['Lessons'], ['Workshop']])
  })

  it('applies a Pending Save once, even if its tab lives on or two pages recover it', async () => {
    const { a, b, breakdown } = await pair()
    b.find(breakdown.id).title = 'Theirs'
    await settle()
    // This tab's own save fails, so only the Pending Save has the edit.
    a.find(breakdown.id).title = 'Mine'
    await nextTick()
    commit.mockRejectedValueOnce(Error('Full'))
    a.page.hide()
    await vi.advanceTimersByTimeAsync(1)
    const [[key, raw]] = [...storage.items]
    await open()
    expect([titles(), waiting()]).toEqual([['Other', 'Theirs'], ['Mine']])
    storage.items.set(key, raw)
    await open()
    expect([titles(), waiting()]).toEqual([['Other', 'Theirs'], ['Mine']])
    a.page.show()
    a.find(breakdown.id).title = 'Mine, later'
    await settle()
    // That version moved on, and a late replay still changes nothing.
    storage.items.set(key, raw)
    const tab = await open()
    expect([titles(), waiting()]).toEqual([['Other', 'Theirs'], ['Mine, later']])
    // Nor does it ask again about what was decided.
    await tab.chooseVersion(tab.waitingVersions.value[0], false)
    storage.items.set(key, raw)
    await open()
    expect([titles(), waiting()]).toEqual([['Other', 'Theirs'], []])
  })

  it('a Pending Save that could not be removed does not bring back what was deleted since', async () => {
    const { a, breakdown } = await pair()
    a.find(breakdown.id).title = 'Recovered'
    a.entry('move').name = 'Recovered move'
    await nextTick()
    a.page.hide()
    kv.crash()
    storage.removeItem.mockImplementationOnce(() => { throw Error('Denied') })
    const tab = await open()
    expect(tab.titles()).toEqual(['Recovered', 'Other'])
    expect(storage.items.size).toBe(1)
    await tab.trashLocal(tab.find(breakdown.id))
    tab.state.library.splice(0, 1)
    await settle()
    const reopened = await open()
    expect(reopened.titles()).toEqual(['Other'])
    expect(reopened.names()).toEqual(['Spin'])
    expect(reopened.localTrash.value).toMatchObject([{ name: 'Recovered' }])
    expect(storage.items.size).toBe(0)
  })
})

describe('data from older versions', () => {
  it('recovers an old Pending Save, but not over newer work', async () => {
    const breakdown = makeBreakdown({ title: 'Saved' })
    db.set('plans', [breakdown])
    db.set('library', [])
    const pending = (title: string, updatedAt: number) =>
      storage.items.set(pendingKey, JSON.stringify({ plans: [{ ...breakdown, title, updatedAt }], library: [{ id: 'm', name: 'Move' }] }))
    pending('Unsaved', breakdown.updatedAt + 1)
    const tab = await open()
    expect(tab.titles()).toEqual(['Unsaved'])
    expect(tab.names()).toEqual(['Move'])
    expect(storage.items.size).toBe(0)
    tab.find(breakdown.id).title = 'Newer work'
    await settle()
    pending('Unsaved', breakdown.updatedAt + 1)
    expect((await open()).titles()).toEqual(['Newer work'])
    pending('Stale tab', breakdown.updatedAt - 1)
    expect((await open()).titles()).toEqual(['Newer work'])
    expect(waiting()).toEqual(['Stale tab'])

    // Later each tab had its own, at first without folders.
    storage.items.set(pendingKey + ':tab', tabPendingSave())
    const later = await open()
    expect(later.find('old-1')).toMatchObject({ title: 'Footwork', slug: 'Footwork', patterns: [{ notes: 'One-foot crawl.', timestamp: 6 }] })
    expect(later.names().sort()).toEqual(['Footwork drill', 'Move'])
    expect(storage.items.size).toBe(0)
  })

  it('migrates once, leaves the old lists alone and can be interrupted', async () => {
    const old = [{ ...makeBreakdown({ title: 'Old' }), slug: undefined, song: undefined, bpm: undefined }]
    const library = [{ id: 'l', name: 'Drill', notes: 'old notes' }]
    db.set('plans', old)
    db.set('library', library)
    commit.mockRejectedValueOnce(Error('Interrupted'))
    expect((await open()).readFailed.value).toBe(true)
    expect([...db]).toEqual([['plans', old], ['library', library]])
    const tab = await open()
    expect(tab.find(old[0].id)).toMatchObject({ title: 'Old', slug: 'Old', song: '', bpm: null })
    expect(tab.state.library).toEqual([{ id: 'l', name: 'Drill' }])
    expect([db.get('plans'), db.get('library')]).toEqual([old, library])

    // A tab that still runs the old version writes its whole list for every edit.
    tab.createBreakdown({ title: 'New' })
    await settle()
    db.set('plans', [{ ...old[0], title: 'Edited in the old tab', updatedAt: old[0].updatedAt + 1 }])
    await tab.look()
    expect(tab.titles()).toEqual(['New', 'Edited in the old tab'])

    // The old list still has it, which doesn't bring it back.
    await tab.trashLocal(tab.find(old[0].id))
    await settle()
    await tab.look()
    expect(tab.titles()).toEqual(['New'])

    // Nor does it after a reset.
    const list = structuredClone(db.get('plans'))
    await tab.wipeAllData()
    db.set('plans', list)
    expect((await open()).titles()).toEqual([])

    // A Move Library that was emptied on purpose stays empty.
    kv.resetKv()
    db.set('plans', old)
    db.set('library', [])
    expect((await open()).names()).toEqual([])

    // Records had no versions at first.
    kv.resetKv()
    seedRecords()
    const before = structuredClone([...db])
    commit.mockRejectedValueOnce(Error('Interrupted'))
    expect((await open()).readFailed.value).toBe(true)
    expect([...db]).toEqual(before)
    const [a, b] = [await open(), await open()]
    const [unversioned, versions] = apart(db)
    expect(unversioned, 'nothing else changed').toEqual(before.filter(([key]) => key !== 'records'))
    expect(versions).toEqual(Array(16).fill(1))
    expect(db.get('records')).toEqual(storedRecords(0).records)
    commit.mockClear()
    await a.look()
    await b.look()
    expect((await open()).titles()).toEqual(['Turn', 'Basics'])
    expect(commit, 'current data is not written again').not.toHaveBeenCalled()

    // A tab of that release still stores what it knows. Its edit comes in like any other.
    const { version: _, ...kept } = db.get('breakdown:kept') as StoredRecord<Breakdown>
    db.set('breakdown:kept', { ...kept, revision: 'theirs', history: [kept.revision], value: { ...kept.value, title: 'Basics, edited' } })
    await a.look()
    expect(a.titles()).toEqual(['Turn', 'Basics, edited'])
    expect(db.get('breakdown:kept')).toMatchObject({ version: 1, revision: 'theirs' })

    // What was deleted or waits for a choice is still that, and comes back whole.
    expect(a.localTrash.value.map(item => item.name).sort()).toEqual(['Archive', 'Thrown away'])
    expect([a.names(), waiting()]).toEqual([['Pivot', 'Slingshot'], ['Turn']])
    await a.restoreLocal('id85')
    expect([titles(), waiting()]).toEqual([['Basics, edited', 'Drill', 'Turn'], ['Drill', 'Turn']])
    const choice = a.waitingVersions.value.find(({ of }) => of === 'id21')!
    await a.chooseVersion(choice, true)
    expect(a.find('id21')).toMatchObject({ folder: ['Archive', 'March'], patterns: [{ notes: 'Drill, other tab', timestamp: 1 }] })

    // What is new has its version from the start: a Breakdown, a version that waits, a deletion and a Pending Save.
    const changes = [
      () => { a.createBreakdown({ title: 'New' }) },
      () => { b.find('kept').title = 'Basics, elsewhere' },
      () => a.trashLocal(a.find('id21')),
    ]
    for (const change of changes) {
      const known = new Set(db.keys())
      await change()
      await settle()
      const added = new Map([...db].filter(([key]) => !known.has(key)))
      expect(new Set(apart(added)[1])).toEqual(new Set([1]))
    }
    a.find('kept').title = 'Unsaved'
    await nextTick()
    a.page.hide()
    expect([...storage.items.values()].map(raw => JSON.parse(raw).version)).toEqual([1])
  })

  it('offers everything as a backup when the migration cannot be stored', async () => {
    const breakdown = makeBreakdown({ title: 'Old' })
    db.set('plans', [breakdown])
    db.set('library', [{ id: 'l', name: 'Drill' }])
    storage.items.set(pendingKey, JSON.stringify({ plans: [{ ...breakdown, title: 'Old, unsaved' }], library: [{ id: 'l', name: 'Drill' }] }))
    commit.mockRejectedValue(Error('Quota'))
    for (const title of ['Old, unsaved', 'Old']) {
      const tab = await open()
      expect(tab.readFailed.value).toBe(true)
      expect(tab.pendingSaveRecovery.value!.data).toMatchObject({ breakdowns: [{ title }], library: [{ name: 'Drill' }] })
      storage.items.delete(pendingKey)
    }
    expect([...db.keys()]).toEqual(['plans', 'library'])
  })
})

describe('several tabs', () => {
  it('keeps an edited item that another tab deleted, whichever saves first', async () => {
    const { a, b, breakdown, other } = await pair()
    await a.trashLocal(a.find(breakdown.id))
    a.state.library.splice(0, 1)
    await settle()
    b.find(breakdown.id).title = 'Turn, edited'
    b.entry('move').name = 'Pivot, edited'
    await settle()
    expect(titles()).toEqual(['Other', 'Turn, edited'])
    expect(storedEntries().map(item => item.name).sort()).toEqual(['Pivot, edited', 'Spin'])
    // It went on from the deleted version, so nothing is left in the trash.
    await a.look()
    expect(a.localTrash.value).toEqual([])

    b.find(other.id).title = 'Other, edited'
    b.entry('spin').name = 'Spin, edited'
    await settle()
    // This tab still has the versions from before both edits.
    a.state.library.splice(a.state.library.indexOf(a.entry('spin')), 1)
    await expect(a.trashLocal(a.find(other.id))).rejects.toThrow('changed in another tab')
    await settle()
    expect(titles()).toEqual(['Other, edited', 'Turn, edited'])
    expect(a.titles().sort()).toEqual(['Other, edited', 'Turn, edited'])
    expect(a.names().sort()).toEqual(['Pivot, edited', 'Spin, edited'])

    // One that wasn't edited goes, and later saves don't bring it back.
    await b.look()
    await a.trashLocal(a.find(other.id))
    await b.look()
    b.find(breakdown.id).title = 'Turn, again'
    await settle()
    expect([titles(), b.titles()]).toEqual([['Turn, again'], ['Turn, again']])

    // Nor do edits that were undone before they were stored.
    await a.look()
    b.find(breakdown.id).title = 'Turn, mistyped'
    await nextTick()
    commit.mockRejectedValueOnce(Error('Full'))
    b.page.hide()
    await vi.advanceTimersByTimeAsync(1)
    b.find(breakdown.id).title = 'Turn, again'
    await a.trashLocal(a.find(breakdown.id))
    await b.look()
    expect([titles(), b.titles()]).toEqual([[], []])
  })

  it('a version that waits for a choice is safe until the user makes it', async () => {
    const { a, b, breakdown, other } = await pair()
    const id = breakdown.id
    a.find(id).title = 'From A'
    await settle()
    // Typing goes on while the first part of it is being stored.
    b.find(id).patterns[0].notes = 'One'
    let stored = () => {}
    commit.mockImplementationOnce(() => new Promise<void>(resolve => { stored = resolve }))
    await settle()
    b.find(id).patterns[0].notes = 'One two'
    await vi.advanceTimersByTimeAsync(1)
    stored()
    await settle()
    expect(titles()).toEqual(['From A', 'Other'])
    expect(waitingVersions()).toMatchObject([{ id, title: 'Turn', patterns: [{ notes: 'One two' }, {}] }])
    expect(b.find(id).title).toBe('From A')

    // A backup has both, and Drive gets neither.
    expect(b.forBackup().map(item => item.title).sort()).toEqual(['From A', 'Other', 'Turn (other version)'])
    expect(await b.removeSavedLocal(b.find(id), JSON.parse(JSON.stringify(b.find(id))), () => true)).toBe(false)

    // It goes to the trash and comes back with its Breakdown.
    await a.look()
    const deleted = await a.trashLocal(a.find(id))
    expect([titles(), waiting()]).toEqual([['Other'], []])
    await a.restoreLocal(deleted.id)
    expect([titles(), waiting()]).toEqual([['From A', 'Other'], ['Turn']])

    // What the user didn't see isn't replaced.
    const c = await open()
    const [choice] = c.waitingVersions.value
    await a.look()
    a.find(id).title = 'From A, later'
    await settle()
    await expect(c.chooseVersion(choice, true)).rejects.toThrow('nothing was replaced')
    expect([titles(), waiting()]).toEqual([['From A, later', 'Other'], ['Turn']])

    // The chosen version stays where the Breakdown is by now, and the other one is gone everywhere.
    a.moveBreakdown(a.find(id), ['Lessons'])
    await settle()
    await c.look()
    const earlier = { ...choice, record: { ...choice.record, revision: 'earlier' } }
    await expect(c.chooseVersion(earlier, false)).rejects.toThrow('nothing was replaced')
    expect(waiting()).toEqual(['Turn'])
    await c.chooseVersion(choice, true)
    expect([titles(), waiting()]).toEqual([['Other', 'Turn'], []])
    expect(c.find(id)).toMatchObject({ folder: ['Lessons'], patterns: [{ notes: 'One two' }, {}] })
    await a.look()
    expect(a.find(id).title).toBe('Turn')
    expect(a.find(other.id).title).toBe('Other')
  })

  it('combines a new URL or folder with edits from another tab', async () => {
    const { a, b, breakdown, other } = await pair()
    a.setSlug(a.find(breakdown.id), 'lesson')
    a.moveBreakdown(a.find(breakdown.id), ['Lessons'])
    await settle()
    b.find(breakdown.id).patterns[0].notes = 'Slower'
    await settle()
    a.moveBreakdown(a.find(breakdown.id), ['Workshop'])
    await settle()
    expect(titles()).toEqual(['Other', 'Turn'])
    expect(storedBreakdowns().find(item => item.id === breakdown.id)).toMatchObject({ slug: 'lesson', folder: ['Workshop'], patterns: [{ notes: 'Slower' }, {}] })

    // Typing goes on while an address is combined with the other tab's notes.
    a.find(breakdown.id).patterns[0].notes = 'From A'
    await settle()
    b.setSlug(b.find(breakdown.id), 'class')
    let stored = () => {}
    commit.mockImplementationOnce(() => new Promise<void>(resolve => { stored = resolve }))
    await settle()
    b.find(breakdown.id).patterns[1].notes = 'From B'
    await vi.advanceTimersByTimeAsync(1)
    stored()
    await settle()
    const notes = (list: typeof breakdown[]) => list.filter(item => item.id !== other.id).map(item => item.patterns.map(segment => segment.notes))
    expect(notes(storedBreakdowns())).toEqual([['From A', '']])
    expect(notes(waitingVersions())).toEqual([['Slower', 'From B']])

    // Two new Breakdowns with one title never share an address.
    a.nameSlug(a.createBreakdown({ title: 'Same' }))
    b.nameSlug(b.createBreakdown({ title: 'same' }))
    await settle()
    expect(storedBreakdowns().map(item => item.slug!.toLowerCase()).sort()).toEqual(expect.arrayContaining(['class', 'other', 'same', 'same_2']))
  })
})

describe('the trash', () => {
  it('the trash keeps an item for 30 days', async () => {
    const { a, other } = await pair()
    const day = 24 * 60 * 60_000
    const { id } = await a.trashLocal(a.find(other.id))
    await vi.advanceTimersByTimeAsync(30 * day)
    expect((await open()).localTrash.value).toMatchObject([{ id, name: 'Other', deletedAt: Date.now() - 30 * day }])
    await vi.advanceTimersByTimeAsync(1)
    // Also in a tab that stays open.
    await a.look()
    expect(a.localTrash.value).toEqual([])
    expect((await open()).localTrash.value).toEqual([])
  })

  it('Undo changes nothing if the item changed since', async () => {
    const { a, b, breakdown, other } = await pair()
    // The other tab goes on editing, which brings it back there. Its version stands.
    const edited = await a.trashLocal(a.find(breakdown.id))
    b.find(breakdown.id).title = 'Turn, edited'
    await settle()
    // Restored in the other tab.
    const restored = await a.trashLocal(a.find(other.id))
    await b.restoreLocal(restored.id)
    const before = structuredClone([...db])
    for (const { id } of [edited, restored]) await expect(a.restoreLocal(id, true)).rejects.toThrow('nothing was changed')
    expect([...db]).toEqual(before)
    expect(a.titles().sort()).toEqual(['Other', 'Turn, edited'])

    // Edits that didn't begin with the deleted version compete with it, so the user chooses.
    const { id } = await a.trashLocal(a.find(breakdown.id))
    const [key, live] = ['breakdown:' + breakdown.id, { ...breakdown, title: 'Theirs' }]
    db.set(key, { revision: 'theirs', history: [], position: 0, value: live })
    await expect(a.restoreLocal(id, true)).rejects.toThrow('nothing was changed')
    expect(titles()).toEqual(['Other', 'Theirs'])
    await a.restoreLocal(id)
    expect([titles(), waiting()]).toEqual([['Other', 'Theirs'], ['Turn, edited']])
  })

  it('a folder comes back whole, around what took its place meanwhile', async () => {
    const { a, b, breakdown, other } = await pair()
    a.moveBreakdown(a.find(breakdown.id), ['Lessons', 'Footwork'])
    a.createFolder(['Lessons'], 'Empty')
    a.nameSlug(a.find(breakdown.id))
    await settle()
    await b.look()
    // Not seen by the first tab yet. It is in the folder, so it goes too.
    b.moveBreakdown(b.find(other.id), ['Lessons'])
    await settle()
    const { id } = await a.trashLocal(['Lessons'])
    expect([a.titles(), a.folders()]).toEqual([[], []])
    await b.look()
    expect([b.titles(), b.folders()]).toEqual([[], []])

    // Its name and a URL are taken by now.
    b.createFolder([], 'lessons')
    b.setSlug(b.createBreakdown({ title: 'New' }), 'Turn')
    await settle()
    expect(await a.restoreLocal(id)).toEqual({ folder: [], moved: false })
    expect(a.titles().sort()).toEqual(['New', 'Other', 'Turn'])
    expect(a.folders()).toEqual([['lessons'], ['lessons', 'Empty'], ['lessons', 'Footwork']])
    expect(storedBreakdowns().map(item => item.slug).sort()).toEqual(['Other', 'Turn', 'Turn_2'])

    // Without its folder it comes back to the top level.
    const inside = await a.trashLocal(a.find(breakdown.id))
    await a.trashLocal(['lessons'])
    expect(await a.restoreLocal(inside.id)).toEqual({ folder: [], moved: true })
    expect(a.find(breakdown.id).folder).toBeUndefined()
  })
})

describe('folders, backups and saving to Drive', () => {
  it('moves a folder with everything in it, and refuses a name that is taken', async () => {
    const tab = await open()
    const breakdown = tab.createBreakdown({ title: 'Turn', folder: ['Lessons', 'Footwork', 'Basics'] })
    tab.createFolder(['Lessons', 'Footwork'], 'Empty')
    tab.createFolder([], 'Archive')
    tab.moveFolder(['Lessons', 'Footwork'], ['Archive'])
    await settle()
    const again = await open()
    expect(again.find(breakdown.id).folder).toEqual(['Archive', 'Footwork', 'Basics'])
    expect(again.folders()).toEqual([['Archive'], ['Archive', 'Footwork'], ['Archive', 'Footwork', 'Basics'], ['Archive', 'Footwork', 'Empty'], ['Lessons']])

    expect(() => again.createFolder([], ' lessons ')).toThrow('already a folder')
    again.createFolder(['Lessons'], 'Archive')
    expect(() => again.moveFolder(['Lessons', 'Archive'], [])).toThrow('already a folder')
    expect(() => again.moveFolder(['Lessons'], ['Lessons', 'Archive'])).toThrow('outside')
  })

  it('removes a Breakdown that Drive confirmed only if nothing changed meanwhile', async () => {
    for (const meanwhile of ['an edit', 'an edit in another tab', 'unsaved edits of another tab', 'an expired connection', 'a later version of the app', 'a later version of its record', 'nothing']) {
      kv.resetKv()
      storage.items.clear()
      const tab = await open()
      const breakdown = tab.createBreakdown({ title: 'Original' })
      await settle()
      const sent = JSON.parse(JSON.stringify(breakdown))
      const record = 'breakdown:' + breakdown.id
      if (meanwhile === 'an edit') breakdown.title = 'Newer'
      if (meanwhile === 'an edit in another tab') db.set(record, { ...db.get(record) as object, revision: 'theirs', value: { ...sent, title: 'Theirs' } })
      if (meanwhile === 'unsaved edits of another tab') storage.items.set(pendingKey, 'unsaved')
      if (meanwhile === 'a later version of the app') db.set('records', { ...db.get('records') as object, version: 2 })
      if (meanwhile === 'a later version of its record') db.set(record, { ...db.get(record) as object, version: 2 })
      const removed = await tab.removeSavedLocal(breakdown, sent, () => meanwhile !== 'an expired connection')
      await settle()
      expect([meanwhile, removed, storedBreakdowns().length]).toEqual([meanwhile, meanwhile === 'nothing', meanwhile === 'nothing' ? 0 : 1])
    }
  })

  it('the backup offered when the database cannot be read has the edits of every tab', async () => {
    const { a, b, breakdown, other } = await pair()
    a.find(breakdown.id).title = 'From A'
    a.entry('move').name = 'Move A'
    a.createFolder([], 'Lessons')
    b.find(breakdown.id).title = 'From B'
    b.find(other.id).title = 'Other, edited'
    b.createBreakdown({ title: 'New' })
    await nextTick()
    a.page.hide()
    b.page.hide()
    kv.crash()
    kv.read.mockRejectedValueOnce(Error('Unavailable'))
    const before = [structuredClone([...db]), new Map(storage.items)]
    const data = (await open()).pendingSaveRecovery.value!.data!
    expect([[...db], storage.items]).toEqual(before)
    expect(data.breakdowns.map(item => item.title.replace(' (other version)', '')).sort()).toEqual(['From A', 'From B', 'New', 'Other, edited'])
    expect(data.library.map(item => item.name)).toEqual(['Move A', 'Spin'])
    expect(data.folders.map(folder => folder.path)).toEqual([['Lessons']])
  })
})
