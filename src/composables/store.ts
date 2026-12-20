import { reactive, ref, toRaw, watch } from 'vue'
import { clear, createStore, get, set } from 'idb-keyval'
import type { LibraryEntry, Pattern, Breakdown } from '../lib/types'
import { newId } from '../lib/ids'
import { makePattern, makeBreakdown, seedLibrary, seedBreakdowns } from '../lib/seed'
import type { ImportResult } from '../lib/transfer'
import { isNamed, sameSlug, slugify, uniqueSlug } from '../lib/slug'

export type SaveStatus = 'loading' | 'saving' | 'saved' | 'error'

interface State {
  loaded: boolean
  breakdowns: Breakdown[]
  library: LibraryEntry[]
}

export const state = reactive<State>({ loaded: false, breakdowns: [], library: [] })
export const saveStatus = ref<SaveStatus>('loading')

let idb: ReturnType<typeof createStore> | null = null
// The storage names keep the app's original id and its old 'plans' key: renaming them would strand
// every saved breakdown.
function db() {
  idb ??= createStore('wcs-sequence-planner', 'kv')
  return idb
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(toRaw(value)))

/*
 * IndexedDB writes are async and may not finish while a page unloads, so when
 * the page is hidden with a save pending we also write a synchronous
 * localStorage snapshot and recover from it on the next load.
 */
const PENDING_KEY = 'wcs-sequence-planner:pending'
// Stored as `plans`, the old name for breakdowns, so a snapshot left by an older version still loads.
interface Snapshot {
  plans: Breakdown[]
  library: LibraryEntry[]
}
function writeSnapshot() {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ plans: state.breakdowns, library: state.library }))
  } catch {
    /* storage full or unavailable */
  }
}
function readSnapshot(): Snapshot | null {
  try {
    const data = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null')
    return data && Array.isArray(data.plans) && Array.isArray(data.library) ? data : null
  } catch {
    return null
  }
}

let saveTimer: ReturnType<typeof setTimeout> | undefined
let pending = false
async function flush(): Promise<void> {
  clearTimeout(saveTimer)
  pending = false
  if (wiped) return
  try {
    await set('plans', clone(state.breakdowns), db())
    await set('library', clone(state.library), db())
    if (!pending) localStorage.removeItem(PENDING_KEY)
    saveStatus.value = 'saved'
  } catch (error) {
    console.error('Saving failed', error)
    saveStatus.value = 'error'
  }
}

function scheduleSave() {
  if (wiped) return
  pending = true
  saveStatus.value = 'saving'
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flush, 350)
}

let loading: Promise<void> | null = null
export function loadStore(): Promise<void> {
  loading ??= (async () => {
    try {
      const [breakdowns, library] = await Promise.all([get<Breakdown[]>('plans', db()), get<LibraryEntry[]>('library', db())])
      const snapshot = readSnapshot()
      state.breakdowns = snapshot?.plans ?? (Array.isArray(breakdowns) ? breakdowns : seedBreakdowns())
      state.library = snapshot?.library ?? (Array.isArray(library) ? library : seedLibrary())
      // Libraries saved when entries still carried default notes.
      state.library = state.library.map(({ id, name }) => ({ id, name }))
      // Breakdowns saved before the song fields existed.
      state.breakdowns.forEach(breakdown => {
        breakdown.song ??= ''
        breakdown.bpm ??= null
        breakdown.slug ??= null
      })
      // Named breakdowns without a URL yet (saved before URLs existed, or never left the editor).
      state.breakdowns.forEach(nameSlug)
      saveStatus.value = 'saved'
      if (snapshot || !Array.isArray(breakdowns) || !Array.isArray(library)) await flush()
      navigator.storage?.persist?.().catch(() => {})
    } catch (error) {
      console.error('Loading failed', error)
      state.breakdowns = seedBreakdowns()
      state.library = seedLibrary()
      saveStatus.value = 'error'
      // Don't save over (or snapshot over) data we merely failed to read.
      state.loaded = true
      return
    }
    state.loaded = true
    watch(() => [state.breakdowns, state.library], scheduleSave, { deep: true })
    const onHide = () => {
      if (!pending) return
      writeSnapshot()
      void flush()
    }
    window.addEventListener('pagehide', onHide)
    document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && onHide())
  })()
  return loading
}

/* ---------- breakdowns ---------- */

/** Slugs a breakdown had earlier in this session, so a URL that was just replaced still resolves. */
const formerSlugs = new Map<string, string>()

/** The breakdown a URL points at: by its slug (ignoring case), its id, or a slug it had before. */
export function findBreakdown(key: string): Breakdown | undefined {
  return (
    state.breakdowns.find(p => p.slug && sameSlug(p.slug, key)) ??
    state.breakdowns.find(p => p.id === key) ??
    state.breakdowns.find(p => p.id === formerSlugs.get(key.toLowerCase()))
  )
}

/** Change a breakdown's URL by hand. The caller checks `slugInUse` first. */
export function setSlug(breakdown: Breakdown, slug: string): void {
  if (breakdown.slug) formerSlugs.set(breakdown.slug.toLowerCase(), breakdown.id)
  breakdown.slug = slug
}

/** What goes in the URL for a breakdown. */
export const routeKey = (breakdown: Breakdown): string => breakdown.slug ?? breakdown.id

/** Whether another breakdown already uses this slug (ignoring case). */
export function slugInUse(slug: string, except?: Breakdown): boolean {
  return state.breakdowns.some(p => p !== except && p.slug != null && sameSlug(p.slug, slug))
}

const otherSlugs = (breakdown: Breakdown) => state.breakdowns.filter(p => p !== breakdown && p.slug).map(p => p.slug!)

/** Give a breakdown its URL from its title, the first time it has a real name. Returns whether it got one. */
export function nameSlug(breakdown: Breakdown): boolean {
  if (breakdown.slug || !isNamed(breakdown.title)) return false
  breakdown.slug = uniqueSlug(slugify(breakdown.title), otherSlugs(breakdown))
  return true
}

export function createBreakdown(fields: Parameters<typeof makeBreakdown>[0] = {}): Breakdown {
  const breakdown = makeBreakdown({ title: 'New breakdown', ...fields })
  state.breakdowns.unshift(breakdown)
  return state.breakdowns[0]
}

export function duplicateBreakdown(breakdown: Breakdown): Breakdown {
  const copy = makeBreakdown({
    title: breakdown.title + ' (copy)',
    description: breakdown.description,
    song: breakdown.song,
    bpm: breakdown.bpm,
    video: breakdown.video ? { ...breakdown.video } : null,
    patterns: breakdown.patterns.map(p => copyPattern(p)),
  })
  state.breakdowns.splice(state.breakdowns.indexOf(breakdown) + 1, 0, copy)
  nameSlug(copy)
  return copy
}

export function deleteBreakdown(breakdown: Breakdown): void {
  const index = state.breakdowns.indexOf(breakdown)
  if (index >= 0) state.breakdowns.splice(index, 1)
}

export function copyPattern(pattern: Pattern): Pattern {
  return { ...clone(pattern), id: newId() }
}

/* ---------- library ---------- */

export function addLibraryEntry(name: string): LibraryEntry | null {
  const trimmed = name.trim()
  if (!trimmed) return null
  const existing = state.library.find(e => e.name.trim().toLowerCase() === trimmed.toLowerCase())
  if (existing) return existing
  const entry = { id: newId(), name: trimmed }
  state.library.push(entry)
  return entry
}

export function patternFromLibrary(entry: LibraryEntry): Pattern {
  return makePattern({ title: entry.name })
}

/* ---------- reset ---------- */

/** Set once everything is deleted, so nothing still in memory gets saved back before the reload. */
let wiped = false

/**
 * Delete everything this app keeps in the browser: breakdowns, the library, the unsaved-changes
 * snapshot and settings. The next load starts fresh with the sample breakdown.
 */
export async function wipeAllData(): Promise<void> {
  wiped = true
  clearTimeout(saveTimer)
  pending = false
  await clear(db())
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('wcs-sequence-planner:')) localStorage.removeItem(key)
  }
}

/* ---------- import ---------- */

export function applyImport(result: ImportResult): { breakdowns: number; library: number } {
  state.breakdowns.unshift(...result.breakdowns)
  // Keep an imported URL if it is free, otherwise number it; unnamed ones get one from the title.
  result.breakdowns.forEach(breakdown => {
    if (breakdown.slug) breakdown.slug = uniqueSlug(breakdown.slug, otherSlugs(breakdown))
    else nameSlug(breakdown)
  })
  const before = state.library.length
  result.library.forEach(e => addLibraryEntry(e.name))
  return { breakdowns: result.breakdowns.length, library: state.library.length - before }
}

