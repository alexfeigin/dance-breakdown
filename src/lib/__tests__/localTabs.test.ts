import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, watch } from 'vue'
import { makeBreakdown, makePattern } from '../seed'
import type { Breakdown, LibraryEntry } from '../types'

vi.mock('../kv', () => import('./fakeKv'))
const kv = await import('./fakeKv')
const { db, commit, storedBreakdowns, storedEntries } = kv
const pendingKey = 'wcs-sequence-planner:pending'
let storage: ReturnType<typeof kv.fakeStorage>

beforeEach(() => {
  kv.resetKv()
  vi.useFakeTimers()
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: () => 'blob:' + Math.random(), revokeObjectURL: vi.fn() }))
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
  const videos = await import('../../composables/localVideos')
  const { flashMessage } = await import('../../composables/flash')
  await store.loadStore()
  return {
    ...store, ...videos, flashMessage, page,
    titles: () => store.state.breakdowns.map(item => item.title),
    names: () => store.state.library.map(item => item.name),
    find: (id: string) => store.state.breakdowns.find(item => item.id === id),
    entry: (id: string) => store.state.library.find(item => item.id === id),
    /** Return to the tab, which reads what others stored. */
    async look() {
      page.show()
      await vi.advanceTimersByTimeAsync(400)
    },
  }
}
const settle = () => vi.advanceTimersByTimeAsync(400)
const titles = () => storedBreakdowns().map(item => item.title).sort()

/** Two tabs showing the same stored data. */
async function pair() {
  const plan = makeBreakdown({ title: 'Turn', patterns: [makePattern({ title: 'A', timestamp: 1 }), makePattern({ title: 'B' })] })
  const other = makeBreakdown({ title: 'Other' })
  db.set('plans', [plan, other])
  db.set('library', [{ id: 'move', name: 'Pivot' }, { id: 'spin', name: 'Spin' }])
  const a = await open()
  const b = await open()
  return { a, b, plan, other }
}

it('keeps a Breakdown another tab created, through autosave and Save locally, after both reload (#30)', async () => {
  const a = await open()
  const b = await open()
  b.createBreakdown({ title: 'From B' })
  b.addLibraryEntry('B move')
  await settle()
  a.createBreakdown({ title: 'From A' })
  a.addLibraryEntry('A move')
  await settle()
  await a.addLocalCopy(makeBreakdown({ title: 'Saved locally' }), new AbortController().signal)
  await settle()
  expect(titles()).toEqual(['From A', 'From B', 'Saved locally'])
  for (const tab of [await open(), await open()]) {
    expect(tab.titles().sort()).toEqual(['From A', 'From B', 'Saved locally'])
    expect(tab.names()).toEqual(expect.arrayContaining(['A move', 'B move']))
  }
})

it('saves different items changed in two tabs', async () => {
  const { a, b, plan, other } = await pair()
  a.find(plan.id)!.title = 'Turn A'
  a.entry('move')!.name = 'Pivot A'
  b.find(other.id)!.title = 'Other B'
  b.entry('spin')!.name = 'Spin B'
  await settle()
  await a.look()
  await b.look()
  expect(titles()).toEqual(['Other B', 'Turn A'])
  expect(a.titles()).toEqual(['Turn A', 'Other B'])
  expect(b.titles()).toEqual(['Turn A', 'Other B'])
  expect(a.names()).toEqual(['Pivot A', 'Spin B'])
  expect(b.names()).toEqual(['Pivot A', 'Spin B'])
  expect([a.flashMessage.value, b.flashMessage.value]).toEqual(['', ''])
})

it('loads the newer version into an unedited tab without saving it again or replacing what is on screen', async () => {
  const { a, b, plan } = await pair()
  const shown = b.find(plan.id)!
  const segment = shown.patterns[0]
  a.find(plan.id)!.patterns.reverse()
  a.find(plan.id)!.patterns[1].notes = 'Slower'
  a.entry('move')!.name = 'Pivot turn'
  await settle()
  commit.mockClear()
  await b.look()
  expect(b.find(plan.id)).toBe(shown)
  expect(shown.patterns.map(item => item.title)).toEqual(['B', 'A'])
  expect(shown.patterns[1]).toBe(segment)
  expect(segment.notes).toBe('Slower')
  expect(b.names()).toEqual(['Pivot turn', 'Spin'])
  expect(b.cutsReplaced.value).toEqual(new Set([plan.id]))
  expect(b.isStored(shown)).toBe(true)
  expect(b.saveStatus.value).toBe('saved')
  expect(commit).not.toHaveBeenCalled()
})

it('reports every Breakdown whose Segments or Cuts changed in one update', async () => {
  const { a, b, plan, other } = await pair()
  a.find(plan.id)!.patterns.pop()
  a.find(other.id)!.patterns.push(makePattern({ title: 'C' }))
  await settle()
  const seen: unknown[] = []
  watch(b.cutsReplaced, ids => seen.push(ids))
  await b.look()
  expect(seen).toEqual([new Set([plan.id, other.id])])
  // A later change elsewhere doesn't report this one again.
  a.find(other.id)!.patterns.pop()
  await settle()
  await b.look()
  expect(seen[1]).toEqual(new Set([other.id]))
})

it('keeps both versions when two tabs change the same item, and the editing tab stays with its copy', async () => {
  const { a, b, plan } = await pair()
  const editing = b.find(plan.id)!
  b.showBreakdown('Turn')
  b.setLocalVideo(plan.id, new File(['video'], 'practice.mp4'))
  const player = b.getLocalVideo(plan.id)!.url
  a.find(plan.id)!.patterns[0].notes = 'From A'
  a.entry('move')!.name = 'Pivot A'
  await settle()
  editing.patterns[0].notes = 'From B'
  b.entry('move')!.name = 'Pivot B'
  await settle()

  const [copy] = storedBreakdowns().filter(item => item.title.includes('conflicting'))
  expect(copy).toMatchObject({ title: 'Turn (conflicting copy)', slug: 'Turn_conflicting_copy' })
  expect(copy.patterns.map(item => [item.title, item.notes])).toEqual([['A', 'From B'], ['B', '']])
  expect(new Set([plan, copy].flatMap(item => [item.id, ...item.patterns.map(segment => segment.id)])).size).toBe(6)
  expect(storedBreakdowns().find(item => item.id === plan.id)).toMatchObject({ title: 'Turn', slug: 'Turn', patterns: [{ notes: 'From A' }, {}] })

  // The same object is still on screen, under its new identity, and keeps its player.
  expect(editing.id).toBe(copy.id)
  expect(b.findBreakdown('Turn')).toBe(editing)
  expect(b.getLocalVideo(copy.id)!.url).toBe(player)
  expect(b.getLocalVideo(plan.id)).toBeNull()
  expect(URL.revokeObjectURL).not.toHaveBeenCalled()
  // Once the address bar has moved on, the old URL is the original's again.
  b.showBreakdown(copy.slug!)
  expect(b.findBreakdown('Turn')!.id).toBe(plan.id)
  expect(b.flashMessage.value).toContain('Pivot B')

  expect(storedEntries().map(item => item.name).sort()).toEqual(['Pivot A', 'Pivot B', 'Spin'])
  // Later edits go to the copy, without another conflict.
  editing.patterns[0].notes = 'More from B'
  await settle()
  await a.look()
  expect(titles()).toEqual(['Other', 'Turn', 'Turn (conflicting copy)'])
  expect(a.find(copy.id)!.patterns[0].notes).toBe('More from B')
  expect(a.find(plan.id)!.patterns[0].notes).toBe('From A')
})

it('keeps an edited item that another tab deleted, whichever saves first', async () => {
  const { a, b, plan, other } = await pair()
  a.deleteBreakdown(a.find(plan.id)!)
  a.state.library.splice(0, 1)
  await settle()
  b.find(plan.id)!.title = 'Turn, edited'
  b.entry('move')!.name = 'Pivot, edited'
  await settle()
  expect(titles()).toEqual(['Other', 'Turn, edited'])
  expect(storedEntries().map(item => item.name).sort()).toEqual(['Pivot, edited', 'Spin'])

  b.find(other.id)!.title = 'Other, edited'
  b.entry('spin')!.name = 'Spin, edited'
  await settle()
  // This tab still has the versions from before both edits.
  a.deleteBreakdown(a.find(other.id)!)
  a.state.library.splice(0, 1)
  await settle()
  expect(titles()).toEqual(['Other, edited', 'Turn, edited'])
  expect(a.titles().sort()).toEqual(['Other, edited', 'Turn, edited'])
  expect(a.names().sort()).toEqual(['Pivot, edited', 'Spin, edited'])
})

it('drops an unedited item that another tab deleted', async () => {
  const { a, b, plan } = await pair()
  a.deleteBreakdown(a.find(plan.id)!)
  a.state.library.splice(0, 1)
  await settle()
  await b.look()
  expect(b.titles()).toEqual(['Other'])
  expect(b.names()).toEqual(['Spin'])
  b.find(b.state.breakdowns[0].id)!.title = 'Edited'
  await settle()
  expect(titles()).toEqual(['Edited'])
})

it('keeps typing that arrives while a save or a conflict is being stored', async () => {
  const { a, b, plan } = await pair()
  let release = () => {}
  const hold = () => commit.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  const inA = a.find(plan.id)!
  inA.patterns[0].notes = 'One'
  hold()
  await settle()
  inA.patterns[0].notes = 'One two'
  await vi.advanceTimersByTimeAsync(1)
  release()
  await settle()
  expect(storedBreakdowns()[0].patterns[0].notes).toBe('One two')
  expect(titles()).toEqual(['Other', 'Turn'])

  const inB = b.find(plan.id)!
  inB.patterns[1].notes = 'B'
  hold()
  await settle()
  inB.patterns[1].notes = 'B typed more'
  inB.patterns.push(makePattern({ title: 'Added meanwhile' }))
  await vi.advanceTimersByTimeAsync(1)
  release()
  await settle()
  expect(inB.title).toBe('Turn (conflicting copy)')
  expect(titles()).toEqual(['Other', 'Turn', 'Turn (conflicting copy)'])
  const copy = storedBreakdowns().find(item => item.id === inB.id)!
  expect(copy.patterns.map(item => item.notes)).toEqual(['', 'B typed more', ''])
  expect(b.find(plan.id)!.patterns[0].notes).toBe('One two')
})

it('combines a URL set in one tab with edits in another, and never gives two Breakdowns the same URL', async () => {
  const { a, b, plan } = await pair()
  a.setSlug(a.find(plan.id)!, 'lesson')
  await settle()
  b.find(plan.id)!.title = 'Turn, edited'
  await settle()
  expect(storedBreakdowns().find(item => item.id === plan.id)).toMatchObject({ slug: 'lesson', title: 'Turn, edited' })
  await a.look()
  const first = a.createBreakdown({ title: 'Same' })
  const second = b.createBreakdown({ title: 'same' })
  a.nameSlug(first)
  b.nameSlug(second)
  b.showBreakdown('same')
  await vi.advanceTimersByTimeAsync(349)
  await settle()
  expect(storedBreakdowns().map(item => item.slug!.toLowerCase()).sort()).toEqual(['lesson', 'other', 'same', 'same_2'])
  // The tab that lost the URL still shows its own Breakdown.
  expect(b.findBreakdown('same')).toBe(second)
  expect(second.slug).toMatch(/_2$/)
})

it('typing while a URL change is combined with another tab’s edits never overwrites those edits', async () => {
  const { a, b, plan } = await pair()
  a.find(plan.id)!.patterns[0].notes = 'From A'
  await settle()
  const inB = b.find(plan.id)!
  b.setSlug(inB, 'lesson')
  let release = () => {}
  commit.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  await settle()
  inB.patterns[1].notes = 'From B'
  await vi.advanceTimersByTimeAsync(1)
  release()
  await settle()
  expect(storedBreakdowns().map(item => item.patterns.map(segment => segment.notes))).toEqual(
    expect.arrayContaining([['From A', ''], ['', 'From B']]))
  expect(titles()).toEqual(['Other', 'Turn', 'Turn (conflicting copy)'])
})

it('a recovered URL change does not let its tab overwrite what it was combined with', async () => {
  const { a, b, plan } = await pair()
  a.find(plan.id)!.patterns[0].notes = 'From A'
  await settle()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  b.setSlug(b.find(plan.id)!, 'lesson')
  await nextTick()
  commit.mockRejectedValueOnce(Error('Full'))
  b.page.hide()
  await vi.advanceTimersByTimeAsync(1)
  await open()
  b.page.show()
  await settle()
  expect(b.find(plan.id)).toMatchObject({ slug: 'lesson', patterns: [{ notes: 'From A' }, {}] })
  expect(titles()).toEqual(['Other', 'Turn'])
  expect(storedBreakdowns().find(item => item.id === plan.id)!.patterns[0].notes).toBe('From A')
})

it.each(['commits', 'is aborted'])('undoing an edit while it is being stored survives a crash when that write %s', async outcome => {
  const { a } = await pair()
  let finish = () => {}
  commit.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    finish = outcome === 'commits' ? resolve : () => reject(Error('Aborted'))
  }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  a.entry('move')!.name = 'Intermediate'
  await settle()
  a.entry('move')!.name = 'Pivot'
  await nextTick()
  commit.mockImplementationOnce(() => new Promise<void>(() => {}))
  a.page.hide()
  finish()
  await vi.advanceTimersByTimeAsync(1)
  expect(storedEntries()[0].name).toBe(outcome === 'commits' ? 'Intermediate' : 'Pivot')
  kv.crash()
  const reopened = await open()
  expect(reopened.names()).toEqual(['Pivot', 'Spin'])
  expect(storedEntries().map(item => item.name)).toEqual(['Pivot', 'Spin'])
})

it('an edit that was undone before it was ever stored does not compete with another tab', async () => {
  const { a, b, plan } = await pair()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  commit.mockRejectedValueOnce(Error('Aborted'))
  a.entry('move')!.name = 'Intermediate'
  await settle()
  a.entry('move')!.name = 'Pivot'
  b.entry('move')!.name = 'From B'
  b.find(plan.id)!.title = 'Turn B'
  await nextTick()
  await b.look()
  await a.look()
  expect(a.names()).toEqual(['From B', 'Spin'])
  expect(storedEntries().map(item => item.name)).toEqual(['From B', 'Spin'])
  expect(a.flashMessage.value).toBe('')
})

it('tells the user about a conflict once the page is visible again', async () => {
  const { a, b, plan } = await pair()
  a.find(plan.id)!.title = 'A'
  await settle()
  b.find(plan.id)!.title = 'B'
  await vi.advanceTimersByTimeAsync(1)
  b.page.hide()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(b.flashMessage.value).toBe('')
  b.page.show()
  expect(b.flashMessage.value).toContain('“B (conflicting copy)” has your edits')
})

it('gives a Breakdown that still has its default title no URL on load, also as it was spelled before #24', async () => {
  db.set('plans', ['New Breakdown', 'New breakdown', 'Named'].map(title => ({ ...makeBreakdown({ title }), updatedAt: Date.now() - 120_000 })))
  const tab = await open()
  await settle()
  expect(tab.titles()).toEqual(['New Breakdown', 'New breakdown', 'Named'])
  expect(tab.state.breakdowns.map(item => item.slug)).toEqual([null, null, 'Named'])
})

it('two first visits at once share one starter Move Library', async () => {
  const [a, b] = [await open(), await open()]
  expect(new Set(a.names()).size).toBe(a.names().length)
  expect(b.names()).toEqual(a.names())
  a.addLibraryEntry('Pivot')
  b.addLibraryEntry('pivot')
  await settle()
  await a.look()
  await b.look()
  expect(storedEntries().filter(item => item.name.toLowerCase() === 'pivot')).toHaveLength(1)
  expect(b.names()).toEqual(a.names())
})

/* ---------- Pending Save ---------- */

/** Edit in a tab that dies right after its page is hidden. */
async function dieWith(tab: Awaited<ReturnType<typeof open>>, edit: () => void) {
  edit()
  await nextTick()
  tab.page.hide()
  kv.crash()
}

it('recovers a Pending Save, and an older one becomes a copy instead of undoing newer work', async () => {
  const { a, b, plan, other } = await pair()
  await dieWith(a, () => {
    a.find(plan.id)!.title = 'Turn, unsaved'
    a.deleteBreakdown(a.find(other.id)!)
    a.createBreakdown({ title: 'New' })
  })
  expect(kv.pendingKeys(storage.items)).toHaveLength(1)
  const recovered = await open()
  expect(recovered.titles()).toEqual(['New', 'Turn, unsaved'])
  expect(kv.pendingKeys(storage.items)).toEqual([])
  expect(b.titles()).toEqual(['Turn', 'Other'])

  await dieWith(b, () => { b.find(plan.id)!.title = 'Turn, stale tab' })
  const again = await open()
  expect(again.titles().sort()).toEqual(['New', 'Turn, stale tab (conflicting copy)', 'Turn, unsaved'])
  expect(again.find(plan.id)!.title).toBe('Turn, unsaved')
  expect(again.flashMessage.value).toContain('Turn, stale tab (conflicting copy)')
})

it('recovers the edits of two tabs that closed together', async () => {
  const { a, b, plan, other } = await pair()
  a.find(plan.id)!.title = 'From A'
  b.find(other.id)!.title = 'From B'
  await nextTick()
  a.page.hide()
  b.page.hide()
  kv.crash()
  expect((await open()).titles()).toEqual(['From A', 'From B'])
})

it('applies a Pending Save once, even if its tab lives on or two pages recover it', async () => {
  const { a, b, plan } = await pair()
  b.find(plan.id)!.title = 'Theirs'
  await settle()
  // This tab's own save fails, so only the Pending Save has the edit.
  vi.spyOn(console, 'error').mockImplementation(() => {})
  a.find(plan.id)!.title = 'Mine'
  await nextTick()
  commit.mockRejectedValueOnce(Error('Full'))
  a.page.hide()
  await vi.advanceTimersByTimeAsync(1)
  const [[key, raw]] = [...storage.items]
  const copies = () => titles().filter(title => title.includes('conflicting'))
  await open()
  expect(copies()).toEqual(['Mine (conflicting copy)'])
  storage.items.set(key, raw)
  await open()
  expect(copies()).toEqual(['Mine (conflicting copy)'])
  a.page.show()
  a.find(plan.id)!.title = 'Mine, later'
  await settle()
  expect(titles()).toEqual(['Mine, later (conflicting copy)', 'Other', 'Theirs'])
  // The copy moved on, and a late replay still changes nothing.
  storage.items.set(key, raw)
  await open()
  expect(titles()).toEqual(['Mine, later (conflicting copy)', 'Other', 'Theirs'])
})

it('does not mistake its own save, finished while the page was hiding, for another tab’s', async () => {
  const { a, plan } = await pair()
  let release = () => {}
  a.find(plan.id)!.title = 'First'
  commit.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  await settle()
  a.find(plan.id)!.title = 'Second'
  await nextTick()
  a.page.hide()
  release()
  // The first save commits. The page dies before the next one does.
  commit.mockImplementationOnce(() => new Promise<void>(() => {}))
  await vi.advanceTimersByTimeAsync(1)
  kv.crash()
  expect(titles()).toEqual(['First', 'Other'])
  expect((await open()).titles()).toEqual(['Second', 'Other'])
})

it('recovers a Pending Save once, even if it could not be removed and its item was deleted since', async () => {
  const { a, plan } = await pair()
  await dieWith(a, () => {
    a.find(plan.id)!.title = 'Recovered'
    a.entry('move')!.name = 'Recovered move'
  })
  storage.removeItem.mockImplementationOnce(() => { throw Error('Denied') })
  const tab = await open()
  expect(tab.titles()).toEqual(['Recovered', 'Other'])
  expect(kv.pendingKeys(storage.items)).toHaveLength(1)
  tab.deleteBreakdown(tab.find(plan.id)!)
  tab.state.library.splice(0, 1)
  await settle()
  const reopened = await open()
  expect(reopened.titles()).toEqual(['Other'])
  expect(reopened.names()).toEqual(['Spin'])
  expect(kv.pendingKeys(storage.items)).toEqual([])
})

it('does not recover a Pending Save that its own tab stored but could not remove', async () => {
  const { a, b, plan } = await pair()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  a.find(plan.id)!.title = 'Stored'
  await nextTick()
  storage.removeItem.mockImplementationOnce(() => { throw Error('Denied') })
  a.page.hide()
  await vi.advanceTimersByTimeAsync(1)
  expect(titles()).toEqual(['Other', 'Stored'])
  expect(kv.pendingKeys(storage.items)).toHaveLength(1)
  await b.look()
  b.deleteBreakdown(b.find(plan.id)!)
  await settle()
  kv.crash()
  expect((await open()).titles()).toEqual(['Other'])
})

describe('a tab that returns after another page recovered its Pending Save', () => {
  /** `a` renames Turn and Pivot, but only its Pending Save has that. A new tab recovers it. */
  async function returning() {
    const { a, b, plan } = await pair()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    a.find(plan.id)!.title = 'Recovered'
    a.entry('move')!.name = 'Recovered move'
    await nextTick()
    commit.mockRejectedValueOnce(Error('Full'))
    a.page.hide()
    await vi.advanceTimersByTimeAsync(1)
    return { a, b, plan }
  }

  it.each(['when it returns', 'from a second Pending Save'])('does not bring back what was deleted since, %s', async how => {
    const { a, plan } = await returning()
    const fresh = await open()
    expect(fresh.titles()).toEqual(['Recovered', 'Other'])
    fresh.deleteBreakdown(fresh.find(plan.id)!)
    fresh.state.library.splice(0, 1)
    await settle()
    if (how === 'when it returns') await a.look()
    else {
      kv.read.mockRejectedValueOnce(Error('Unavailable'))
      a.page.hide()
      await vi.advanceTimersByTimeAsync(1)
      expect(kv.pendingKeys(storage.items)).toHaveLength(1)
      kv.crash()
      expect((await open()).titles()).toEqual(['Other'])
    }
    expect(titles()).toEqual(['Other'])
    expect(storedEntries().map(item => item.name)).toEqual(['Spin'])
    if (how === 'when it returns') expect([a.titles(), a.names(), a.saveStatus.value]).toEqual([['Other'], ['Spin'], 'saved'])
  })

  it('keeps what was typed after the recovery', async () => {
    const { a, plan } = await returning()
    const fresh = await open()
    fresh.deleteBreakdown(fresh.find(plan.id)!)
    await settle()
    a.find(plan.id)!.title = 'Recovered, and more'
    await a.look()
    expect(titles()).toEqual(['Other', 'Recovered, and more'])
  })

  it('shows later edits of the recovered item instead of making a copy', async () => {
    const { a, plan } = await returning()
    const fresh = await open()
    fresh.find(plan.id)!.title = 'Continued'
    await settle()
    await a.look()
    expect(titles()).toEqual(['Continued', 'Other'])
    expect(a.titles()).toEqual(['Continued', 'Other'])
  })

  it.each(['edited', 'deleted'])('leaves a recovered conflicting copy that was %s since alone', async how => {
    const { a, b, plan } = await returning()
    b.find(plan.id)!.title = 'Theirs'
    await settle()
    const fresh = await open()
    const copy = fresh.state.breakdowns.find(item => item.title === 'Recovered (conflicting copy)')!
    if (how === 'edited') {
      copy.title = 'Continued'
      copy.patterns.pop()
    } else fresh.deleteBreakdown(copy)
    await settle()
    await a.look()
    const expected = how === 'edited' ? ['Continued', 'Other', 'Theirs'] : ['Other', 'Theirs']
    expect(titles()).toEqual(expected)
    expect(a.titles().sort()).toEqual(expected)
  })
})

it('does not recover an edit that a save stored just before its tab closed', async () => {
  const { a, plan } = await pair()
  let release = () => {}
  a.find(plan.id)!.title = 'Stored'
  commit.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve }))
  await settle()
  // The save is still running, so the closing page writes the same edit again.
  a.page.hide()
  kv.read.mockImplementationOnce(() => new Promise<void>(() => {}))
  release()
  await vi.advanceTimersByTimeAsync(1)
  kv.crash()
  expect(titles()).toEqual(['Other', 'Stored'])
  expect(kv.pendingKeys(storage.items)).toHaveLength(1)
  // Another tab deletes it.
  db.delete('breakdown:' + plan.id)
  expect((await open()).titles()).toEqual(['Other'])
})

it('never forgets a recovered Pending Save that is still there, however many tabs follow', async () => {
  const { a, plan } = await pair()
  await dieWith(a, () => { a.find(plan.id)!.title = 'Recovered' })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  storage.removeItem.mockImplementation(() => { throw Error('Denied') })
  const tab = await open()
  tab.deleteBreakdown(tab.find(plan.id)!)
  await settle()
  // As if hundreds of tabs came and went since.
  const marker = db.get('records') as { stored: Record<string, string[]> }
  db.set('records', { ...marker, stored: { ...marker.stored, ...Object.fromEntries(Array.from({ length: 700 }, (_, i) => ['tab' + i, ['x']])) } })
  tab.createBreakdown({ title: 'Later' })
  await settle()
  expect(Object.keys((db.get('records') as typeof marker).stored).length).toBeLessThan(600)
  expect((await open()).titles()).toEqual(['Later', 'Other'])
})

describe('the backup offered when IndexedDB cannot be read', () => {
  type Tab = Awaited<ReturnType<typeof open>>
  async function backup(edit: (a: Tab, b: Tab, plan: Breakdown, other: Breakdown) => void) {
    const { a, b, plan, other } = await pair()
    edit(a, b, plan, other)
    await nextTick()
    a.page.hide()
    b.page.hide()
    kv.crash()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    kv.read.mockRejectedValueOnce(Error('Unavailable'))
    const before = [structuredClone([...db]), new Map(storage.items)]
    const data = (await open()).pendingSaveRecovery.value!.data!
    expect([[...db], storage.items]).toEqual(before)
    return { titles: data.breakdowns.map(item => item.title), names: data.library.map(item => item.name) }
  }

  it.each(['first', 'second'])('has the edits of both tabs, whichever Pending Save is read %s', async order => {
    expect(await backup((a, b, plan, other) => {
      const [one, two] = order === 'first' ? [a, b] : [b, a]
      one.find(plan.id)!.title = 'From A'
      one.entry('move')!.name = 'Move A'
      two.find(other.id)!.title = 'From B'
      two.entry('spin')!.name = 'Move B'
    })).toEqual({ titles: ['From A', 'From B'], names: ['Move A', 'Move B'] })
  })

  it('has both versions of an item that both tabs changed', async () => {
    const { titles, names } = await backup((a, b, plan) => {
      a.find(plan.id)!.title = 'From A'
      a.entry('move')!.name = 'Move A'
      b.find(plan.id)!.title = 'From B'
      b.entry('move')!.name = 'Move B'
    })
    expect(titles).toHaveLength(3)
    expect(titles.map(title => title.replace(' (conflicting copy)', '')).sort()).toEqual(['From A', 'From B', 'Other'])
    expect(names.sort()).toEqual(['Move A', 'Move B', 'Spin'])
  })

  it('has new items in place, no deleted ones, and an edit that competes with a deletion', async () => {
    expect(await backup((a, b, plan, other) => {
      a.deleteBreakdown(a.find(plan.id)!)
      a.deleteBreakdown(a.find(other.id)!)
      a.state.library.splice(0, 1)
      b.find(other.id)!.title = 'Edited'
      b.createBreakdown({ title: 'New' })
      b.addLibraryEntry('New move')
    })).toEqual({ titles: ['New', 'Edited'], names: ['Spin', 'New move'] })
  })

  it('has only the edits when nothing more fitted in browser storage', async () => {
    expect(await backup((a, b, plan, other) => {
      a.find(plan.id)!.title = 'From A'
      b.find(other.id)!.title = 'From B'
      storage.setItem.mockImplementationOnce(() => { throw Error('Quota') })
    })).toEqual({ titles: ['From A', 'From B'], names: ['Pivot', 'Spin'] })
  })

  it('has the unedited items of a Pending Save that does not name their revisions', async () => {
    const { titles, names } = await backup((a, _b, plan) => {
      a.find(plan.id)!.title = 'From A'
      storage.setItem.mockImplementationOnce((key, value) => { storage.items.set(key, JSON.stringify({ ...JSON.parse(value), kept: undefined })) })
    })
    expect(titles).toEqual(['From A', 'Other'])
    expect(names).toEqual(['Pivot', 'Spin'])
  })

  it.each(['first', 'second'])('has a saved Move Library name that only one tab knows, when that tab is read %s', async order => {
    const { a, b, plan, other } = await pair()
    const [knows, stale] = order === 'first' ? [a, b] : [b, a]
    knows.entry('move')!.name = 'New name'
    await settle()
    knows.find(plan.id)!.title = 'From one'
    stale.find(other.id)!.title = 'From the other'
    await nextTick()
    a.page.hide()
    b.page.hide()
    const raws = [...storage.items].sort(([, x], [, y]) => Number(y.includes('New name')) - Number(x.includes('New name'))).map(([, raw]) => raw)
    storage.items.clear()
    ;(order === 'first' ? raws : raws.reverse()).forEach((raw, i) => storage.items.set(pendingKey + ':' + i, raw))
    kv.crash()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    kv.read.mockRejectedValueOnce(Error('Unavailable'))
    const data = (await open()).pendingSaveRecovery.value!.data!
    expect(data.breakdowns.map(item => item.title)).toEqual(['From one', 'From the other'])
    expect(data.library.map(item => item.name).sort()).toEqual(['New name', 'Pivot', 'Spin'])
  })

  it('has an item another tab saved in the meantime beside an older edit', async () => {
    const { a, b, plan, other } = await pair()
    b.find(plan.id)!.title = 'Saved by B'
    b.find(plan.id)!.updatedAt++
    await settle()
    b.find(other.id)!.title = 'From B'
    a.find(plan.id)!.title = 'From A'
    await nextTick()
    a.page.hide()
    b.page.hide()
    kv.crash()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    kv.read.mockRejectedValueOnce(Error('Unavailable'))
    const data = (await open()).pendingSaveRecovery.value!.data!
    expect(data.breakdowns.map(item => item.title).sort()).toEqual(['From A (conflicting copy)', 'From B', 'Saved by B'])
  })
})

/* ---------- data from older versions ---------- */

it('migrates once, leaves the old lists alone and can be interrupted', async () => {
  const plans = [{ ...makeBreakdown({ title: 'Old' }), slug: undefined, song: undefined, bpm: undefined }]
  const library = [{ id: 'l', name: 'Drill', notes: 'old notes' }]
  db.set('plans', plans)
  db.set('library', library)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  commit.mockRejectedValueOnce(Error('Interrupted'))
  expect((await open()).readFailed.value).toBe(true)
  expect([...db]).toEqual([['plans', plans], ['library', library]])
  const tab = await open()
  expect(tab.find(plans[0].id)).toMatchObject({ title: 'Old', slug: 'Old', song: '', bpm: null })
  expect(tab.state.library).toEqual([{ id: 'l', name: 'Drill' }])
  expect([db.get('plans'), db.get('library')]).toEqual([plans, library])
  const before = structuredClone([...db])
  await open()
  expect([...db]).toEqual(before)
})

it('takes edits from a tab running the old version without restoring what was deleted since', async () => {
  const { a, plan, other } = await pair()
  const [oldPlan, oldOther] = structuredClone(db.get('plans') as Breakdown[])
  a.deleteBreakdown(a.find(other.id)!)
  a.state.library.splice(1, 1)
  await settle()
  // The old tab writes its whole list for every edit.
  const added = makeBreakdown({ title: 'Added in the old tab' })
  oldPlan.title = 'Turn, old tab'
  oldPlan.updatedAt++
  db.set('plans', [added, oldPlan, oldOther])
  db.set('library', [...db.get('library') as LibraryEntry[], { id: 'new', name: 'Old tab move' }])
  await a.look()
  expect(a.titles()).toEqual(['Added in the old tab', 'Turn, old tab'])
  expect(a.names()).toEqual(['Pivot', 'Old tab move'])

  // Edited in both versions: keep both, and let the old tab's later edits follow its copy.
  a.find(plan.id)!.title = 'Turn, new tab'
  await settle()
  for (const title of ['Turn, old tab 2', 'Turn, old tab 3']) {
    db.set('plans', [added, { ...oldPlan, title, updatedAt: oldPlan.updatedAt += 1 }, oldOther])
    await a.look()
  }
  expect(a.titles().sort()).toEqual(['Added in the old tab', 'Turn, new tab', 'Turn, old tab 3 (conflicting copy)'])
  // A page that opens takes the old tab's edits too.
  db.set('plans', [added, { ...oldPlan, title: 'Turn, old tab 4', updatedAt: oldPlan.updatedAt += 1 }, oldOther])
  expect((await open()).titles().sort()).toEqual(['Added in the old tab', 'Turn, new tab', 'Turn, old tab 4 (conflicting copy)'])
  // A list from before those edits brings nothing back.
  db.set('plans', [oldOther])
  expect((await open()).titles()).toHaveLength(3)
})

it('a URL that the old version filled in on load is not an edit', async () => {
  const [deleted, edited, last] = ['Deleted', 'Edited', 'Last'].map(title => ({ ...makeBreakdown({ title }), slug: null }))
  db.set('plans', [deleted, edited, last])
  db.set('library', [])
  const tab = await open()
  tab.deleteBreakdown(tab.find(deleted.id)!)
  tab.find(edited.id)!.title = 'Edited here'
  await settle()
  db.set('plans', [{ ...deleted, slug: 'Deleted' }, { ...edited, slug: 'Edited' }, { ...last, slug: 'Last', title: 'Last, old tab', updatedAt: last.updatedAt + 1 }])
  await tab.look()
  expect(tab.titles()).toEqual(['Edited here', 'Last, old tab'])
})

it('offers everything as a backup when the migration cannot be stored', async () => {
  const plan = makeBreakdown({ title: 'Old' })
  db.set('plans', [plan])
  db.set('library', [{ id: 'l', name: 'Drill' }])
  storage.items.set(pendingKey, JSON.stringify({ plans: [{ ...plan, title: 'Old, unsaved' }], library: [{ id: 'l', name: 'Drill' }] }))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  commit.mockRejectedValue(Error('Quota'))
  for (const title of ['Old, unsaved', 'Old']) {
    const tab = await open()
    expect(tab.readFailed.value).toBe(true)
    expect(tab.pendingSaveRecovery.value!.data).toMatchObject({ breakdowns: [{ title }], library: [{ name: 'Drill' }] })
    storage.items.delete(pendingKey)
  }
  expect([...db.keys()]).toEqual(['plans', 'library'])
})

it('recovers an old Pending Save, but not over newer work', async () => {
  const plan = makeBreakdown({ title: 'Saved' })
  db.set('plans', [plan])
  db.set('library', [])
  const pending = (title: string, updatedAt: number) =>
    storage.items.set(pendingKey, JSON.stringify({ plans: [{ ...plan, title, updatedAt }], library: [{ id: 'm', name: 'Move' }] }))
  pending('Unsaved', plan.updatedAt + 1)
  const tab = await open()
  expect(tab.titles()).toEqual(['Unsaved'])
  expect(tab.names()).toEqual(['Move'])
  expect(storage.items.has(pendingKey)).toBe(false)
  tab.find(plan.id)!.title = 'Newer work'
  await settle()
  pending('Unsaved', plan.updatedAt + 1)
  expect((await open()).titles()).toEqual(['Newer work'])
  pending('Stale tab', plan.updatedAt - 1)
  expect((await open()).titles().sort()).toEqual(['Newer work', 'Stale tab (conflicting copy)'])
})

it('stays reset when a tab with the old version writes its list again', async () => {
  const { a, b } = await pair()
  const plans = structuredClone(db.get('plans')) as Breakdown[]
  await a.wipeAllData()
  await b.look()
  expect(b.titles()).toEqual([])
  db.set('plans', plans)
  const tab = await open()
  expect(tab.titles()).toEqual([])
  expect(tab.names()).toContain('Sugar push')
})

it('writes everything again if storage was emptied under an open tab', async () => {
  const { a, plan } = await pair()
  db.clear()
  a.find(plan.id)!.title = 'Still here'
  await settle()
  expect(titles()).toEqual(['Other', 'Still here'])
  expect((await open()).names()).toEqual(['Pivot', 'Spin'])
})

it('stops without writing when a record is damaged, on load and later', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { a, plan } = await pair()
  db.set('breakdown:' + plan.id, { revision: 'x', value: { id: plan.id } })
  const before = structuredClone([...db])
  a.createBreakdown({ title: 'Edit' })
  await settle()
  expect(a.saveStatus.value).toBe('error')
  expect(a.titles()).toHaveLength(3)
  expect((await open()).readFailed.value).toBe(true)
  expect([...db]).toEqual(before)
})

it('keeps fields of a record that this version does not know', async () => {
  const { a, plan } = await pair()
  const key = 'breakdown:' + plan.id
  db.set(key, { ...db.get(key) as object, path: 'Lessons/Spring' })
  db.set('later:Item', { path: 'Item' })
  a.find(plan.id)!.title = 'Edited'
  await settle()
  expect(db.get(key)).toMatchObject({ path: 'Lessons/Spring', value: { title: 'Edited' } })
  expect(db.get('later:Item')).toEqual({ path: 'Item' })
})
