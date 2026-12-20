import { reactive, ref, toRaw, watch } from 'vue'
import { createStore, get, set } from 'idb-keyval'
import type { LibraryEntry, Pattern, Plan } from '../lib/types'
import { newId } from '../lib/ids'
import { makePattern, makePlan, seedLibrary, seedPlans } from '../lib/seed'
import type { ImportResult } from '../lib/transfer'
import { isNamed, sameSlug, slugify, uniqueSlug } from '../lib/slug'

export type SaveStatus = 'loading' | 'saving' | 'saved' | 'error'

interface State {
  loaded: boolean
  plans: Plan[]
  library: LibraryEntry[]
}

export const state = reactive<State>({ loaded: false, plans: [], library: [] })
export const saveStatus = ref<SaveStatus>('loading')

let idb: ReturnType<typeof createStore> | null = null
// The storage names keep the app's original id: renaming them would strand every saved breakdown.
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
interface Snapshot {
  plans: Plan[]
  library: LibraryEntry[]
}
function writeSnapshot() {
  try {
    localStorage.setItem(PENDING_KEY, JSON.stringify({ plans: state.plans, library: state.library }))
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
  try {
    await set('plans', clone(state.plans), db())
    await set('library', clone(state.library), db())
    if (!pending) localStorage.removeItem(PENDING_KEY)
    saveStatus.value = 'saved'
  } catch (error) {
    console.error('Saving failed', error)
    saveStatus.value = 'error'
  }
}

function scheduleSave() {
  pending = true
  saveStatus.value = 'saving'
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flush, 350)
}

let loading: Promise<void> | null = null
export function loadStore(): Promise<void> {
  loading ??= (async () => {
    try {
      const [plans, library] = await Promise.all([get<Plan[]>('plans', db()), get<LibraryEntry[]>('library', db())])
      const snapshot = readSnapshot()
      state.plans = snapshot?.plans ?? (Array.isArray(plans) ? plans : seedPlans())
      state.library = snapshot?.library ?? (Array.isArray(library) ? library : seedLibrary())
      // Libraries saved when entries still carried default notes.
      state.library = state.library.map(({ id, name }) => ({ id, name }))
      // Plans saved before the song fields existed.
      state.plans.forEach(plan => {
        plan.song ??= ''
        plan.bpm ??= null
        plan.slug ??= null
      })
      // Named breakdowns without a URL yet (saved before URLs existed, or never left the editor).
      state.plans.forEach(nameSlug)
      saveStatus.value = 'saved'
      if (snapshot || !Array.isArray(plans) || !Array.isArray(library)) await flush()
      navigator.storage?.persist?.().catch(() => {})
    } catch (error) {
      console.error('Loading failed', error)
      state.plans = seedPlans()
      state.library = seedLibrary()
      saveStatus.value = 'error'
      // Don't save over (or snapshot over) data we merely failed to read.
      state.loaded = true
      return
    }
    state.loaded = true
    watch(() => [state.plans, state.library], scheduleSave, { deep: true })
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

/* ---------- plans ---------- */

/** Slugs a breakdown had earlier in this session, so a URL that was just replaced still resolves. */
const formerSlugs = new Map<string, string>()

/** The breakdown a URL points at: by its slug (ignoring case), its id, or a slug it had before. */
export function findPlan(key: string): Plan | undefined {
  return (
    state.plans.find(p => p.slug && sameSlug(p.slug, key)) ??
    state.plans.find(p => p.id === key) ??
    state.plans.find(p => p.id === formerSlugs.get(key.toLowerCase()))
  )
}

/** Change a breakdown's URL by hand. The caller checks `slugInUse` first. */
export function setSlug(plan: Plan, slug: string): void {
  if (plan.slug) formerSlugs.set(plan.slug.toLowerCase(), plan.id)
  plan.slug = slug
}

/** What goes in the URL for a breakdown. */
export const routeKey = (plan: Plan): string => plan.slug ?? plan.id

/** Whether another breakdown already uses this slug (ignoring case). */
export function slugInUse(slug: string, except?: Plan): boolean {
  return state.plans.some(p => p !== except && p.slug != null && sameSlug(p.slug, slug))
}

const otherSlugs = (plan: Plan) => state.plans.filter(p => p !== plan && p.slug).map(p => p.slug!)

/** Give a breakdown its URL from its title, the first time it has a real name. Returns whether it got one. */
export function nameSlug(plan: Plan): boolean {
  if (plan.slug || !isNamed(plan.title)) return false
  plan.slug = uniqueSlug(slugify(plan.title), otherSlugs(plan))
  return true
}

export function createPlan(fields: Parameters<typeof makePlan>[0] = {}): Plan {
  const plan = makePlan({ title: 'New breakdown', ...fields })
  state.plans.unshift(plan)
  return state.plans[0]
}

export function duplicatePlan(plan: Plan): Plan {
  const copy = makePlan({
    title: plan.title + ' (copy)',
    description: plan.description,
    song: plan.song,
    bpm: plan.bpm,
    video: plan.video ? { ...plan.video } : null,
    patterns: plan.patterns.map(p => copyPattern(p)),
  })
  state.plans.splice(state.plans.indexOf(plan) + 1, 0, copy)
  nameSlug(copy)
  return copy
}

export function deletePlan(plan: Plan): void {
  const index = state.plans.indexOf(plan)
  if (index >= 0) state.plans.splice(index, 1)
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

/* ---------- import ---------- */

export function applyImport(result: ImportResult): { plans: number; library: number } {
  state.plans.unshift(...result.plans)
  // Keep an imported URL if it is free, otherwise number it; unnamed ones get one from the title.
  result.plans.forEach(plan => {
    if (plan.slug) plan.slug = uniqueSlug(plan.slug, otherSlugs(plan))
    else nameSlug(plan)
  })
  const before = state.library.length
  result.library.forEach(e => addLibraryEntry(e.name))
  return { plans: result.plans.length, library: state.library.length - before }
}

