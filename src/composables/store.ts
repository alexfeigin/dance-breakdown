import { reactive, ref, toRaw, watch } from 'vue'
import { browserLocalStore, PendingSaveRecovery, type LocalData } from '../lib/localStore'
import type { LibraryEntry, Pattern, Breakdown } from '../lib/types'
import { newId } from '../lib/ids'
import { UserFacingError } from '../lib/userFacingError'
import { copyContent, makePattern, makeBreakdown, seedLibrary } from '../lib/seed'
import type { ImportResult } from '../lib/transfer'
import { isNamed, sameSlug, slugify, uniqueSlug } from '../lib/slug'

export type SaveStatus = 'loading' | 'saving' | 'saved' | 'error'

interface State extends LocalData {
  loaded: boolean
}

export const state = reactive<State>({ loaded: false, breakdowns: [], library: [] })
export const saveStatus = ref<SaveStatus>('loading')

const storage = browserLocalStore()
export const readFailed = ref(false)
export const pendingSaveRecovery = ref<PendingSaveRecovery>()
export function discardDamagedPendingSave() {
  const pending = pendingSaveRecovery.value
  if (pending && !pending.data) storage.discardPendingSave(pending.raw)
}

const snapshot = (): LocalData => ({ breakdowns: state.breakdowns, library: state.library })
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(toRaw(value)))

let saveTimer: ReturnType<typeof setTimeout> | undefined
let committedRemoval: string | undefined
let pending = false
let revision = 0
/** Pending Saves written on page hide. */
let hides = 0

// One write at a time, each taking its snapshot when it starts. A snapshot taken
// earlier could otherwise land after, and undo, a newer write.
let writes: Promise<unknown> = Promise.resolve()
function inTurn<T>(write: () => Promise<T>): Promise<T> {
  const turn = writes.then(write)
  writes = turn.catch(() => {})
  return turn
}

async function flush(): Promise<void> {
  clearTimeout(saveTimer)
  const saving = revision
  if (wiped) return
  try {
    await inTurn(async () => { if (!wiped) await storage.write(clone(snapshot())) })
    if (saving !== revision || wiped) return
    pending = false
    saveStatus.value = 'saved'
  } catch (error) {
    console.error('Saving failed', error)
    saveStatus.value = 'error'
  }
}

function scheduleSave() {
  // The conditional removal already committed. Avoid rewriting other tabs' data.
  if (committedRemoval !== undefined) {
    const unchanged = committedRemoval === JSON.stringify(snapshot())
    committedRemoval = undefined
    if (unchanged) return
  }
  if (wiped) return
  revision++
  pending = true
  saveStatus.value = 'saving'
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flush, 350)
}

let loading: Promise<void> | null = null
export function loadStore(): Promise<void> {
  loading ??= (async () => {
    try {
      const { data, recovered } = await storage.read()
      state.breakdowns = data.breakdowns ?? []
      state.library = data.library ?? seedLibrary()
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
      if (recovered || !data.library || !data.breakdowns) await flush()
      navigator.storage?.persist?.().catch(() => {})
    } catch (error) {
      if (error instanceof PendingSaveRecovery) {
        pendingSaveRecovery.value = error
        if (error.cause) console.error('Loading failed', error.cause)
      } else console.error('Loading failed', error)
      readFailed.value = true
      state.breakdowns = []
      state.library = []
      saveStatus.value = 'error'
      // Don't save over (or snapshot over) data we merely failed to read.
      state.loaded = true
      return
    }
    state.loaded = true
    watch(() => [state.breakdowns, state.library], scheduleSave, { deep: true })
    const onHide = () => {
      if (!pending) return
      if (storage.writePendingSave(snapshot())) hides++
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
  const copy = copyContent(breakdown, { title: breakdown.title + ' (copy)' })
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

/** Reset local work and preferences while retaining Drive folder references. */
export async function wipeAllData(): Promise<void> {
  if (readFailed.value) throw Error('Cannot reset unread local data')
  wiped = true
  clearTimeout(saveTimer)
  try {
    await storage.reset()
    pending = false
  } catch (error) {
    wiped = false
    scheduleSave()
    throw error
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

/**
 * Store a finished copy, then show it. Until the write succeeds it stays out of
 * the state that autosave and the Pending Save read, so a failed copy cannot
 * come back later and a retry cannot leave two. `signal` can stop it until its
 * own write starts, including while it waits for other writes.
 */
export async function addLocalCopy(copy: Breakdown, signal: AbortSignal): Promise<Breakdown> {
  const failed = () => new UserFacingError('This browser could not store the copy. Check browser storage and retry.')
  if (readFailed.value || wiped) throw failed()
  let started = false
  try {
    return await inTurn(async () => {
      signal.throwIfAborted()
      started = true
      nameSlug(copy)
      let seen
      do {
        if (wiped) throw failed()
        seen = hides
        await storage.write(clone({ ...snapshot(), breakdowns: [copy, ...state.breakdowns] }))
        // A Pending Save written meanwhile lacks the copy and wins on reload. Write again to replace it.
      } while (seen !== hides)
      // Before the next queued write takes its snapshot.
      state.breakdowns.unshift(copy)
      return state.breakdowns[0]
    })
  } catch (error) {
    if (!started) throw error
    console.error('Saving a local copy failed', error)
    throw failed()
  }
}

export async function removeSavedLocal(original: Breakdown, saved: Breakdown, current: () => boolean) {
  const matches = () => !wiped && !pending && !readFailed.value && current()
    && state.breakdowns.includes(original) && JSON.stringify(original) === JSON.stringify(saved)
  if (!matches()) return false
  return inTurn(async () => {
    try {
      await storage.removeSaved(saved, matches)
    } catch {
      return false
    }
    if (!matches()) {
      if (!wiped && state.breakdowns.includes(original)) scheduleSave()
      return false
    }
    // Before the next queued write takes its snapshot.
    deleteBreakdown(original)
    committedRemoval = JSON.stringify(snapshot())
    return true
  })
}
