import { computed, reactive, ref, shallowRef, toRaw, watch } from 'vue'
import { browserLocalStore, PendingSaveRecovery, type ExtraChange, type LocalData } from '../lib/local/localStore'
import { childFolders, existingPart, isInside, samePath, spelled, type FolderPath } from '../lib/breakdown/folders'
import type { Move, Segment, Breakdown } from '../lib/breakdown/types'
import { newId } from '../lib/ids'
import { timings } from '../lib/timings'
import { UserFacingError } from '../lib/userFacingError'
import { duplicateContent, hasInput, makeSegment, makeBreakdown } from '../lib/breakdown/seed'
import type { ImportResult } from '../lib/breakdown/transfer'
import { DEFAULT_TITLE, isNamed, sameSlug, slugify, uniqueSlug } from '../lib/breakdown/slug'
import { isUnsaved, next, saved, type EditEvent, type EditState } from '../lib/breakdown/editState'
import { retryDelay } from '../lib/retry'
import { asBreakdowns, choose, type Choice } from '../lib/local/localChoices'
import { deleteForever, restoreEntry, trashBreakdown, trashFolder, type TrashedItem } from '../lib/local/localTrash'
import { clearWork } from '../lib/drive/workStore'
import { tell } from './messages'
import { releaseLocalVideo } from './localVideos'

export type SaveStatus = 'loading' | 'saving' | 'saved' | 'error'

interface State extends LocalData {
  loaded: boolean
}

export const state = reactive<State>({ loaded: false, breakdowns: [], library: [], folders: [] })
/** The edits of this tab, all Breakdowns and the Move Library together. A version that competes waits in `waitingVersions`. */
const edits = shallowRef<EditState>(saved)
const happened = (event: EditEvent) => { edits.value = next(edits.value, event) }
export const saveStatus = computed<SaveStatus>(() => readFailed.value ? 'error' : !state.loaded ? 'loading'
  : edits.value.at === 'saved' ? 'saved' : edits.value.at === 'failed' ? 'error' : 'saving')
/** After a failed save: whether the edits are at least in a Pending Save, which outlives this tab. */
export const keptAside = ref(false)

/** The Breakdowns whose Segments or Cuts other tabs changed, all those in one update. */
export const cutsReplaced = shallowRef<ReadonlySet<string>>(new Set())

const storage = browserLocalStore({
  applying: update => keepShown(update),
  waiting: list => { waitingVersions.value = list },
  moveConflict: move => tell(`“${move.name}” was changed in another tab too. Both names were kept in the Move Library.`, { tone: 'warning' }),
  cutsReplaced: ids => { cutsReplaced.value = ids },
  removed: id => { if (!undoable.has(id)) void releaseLocalVideo(id) },
  trashed: items => { localTrash.value = items },
})
/** Versions of Breakdowns that were changed in two places. Each waits until the user chooses, newest first. */
export const waitingVersions = shallowRef<readonly Choice[]>([])
export const waitingVersion = (breakdown: Breakdown) => waitingVersions.value.find(({ of }) => of === breakdown.id)
/** Everything a backup has to hold. Nobody can choose there, so a version that waits is a Breakdown of its own in it. */
export const forBackup = () => [...state.breakdowns, ...asBreakdowns(waitingVersions.value)]
/** What was deleted on this browser and can be restored, newest first. */
export const localTrash = shallowRef<TrashedItem[]>([])
/** Deleted here a moment ago. Their local Videos stay open for **Undo**. */
const undoable = new Set<string>()
export const readFailed = ref(false)
export const pendingSaveRecovery = ref<PendingSaveRecovery>()
export function discardDamagedPendingSave() {
  const pending = pendingSaveRecovery.value
  if (pending?.raw !== undefined && !pending.data) storage.discardPendingSave(pending.raw)
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(toRaw(value)))

let saveTimer: ReturnType<typeof setTimeout> | undefined
/** Set when storage changed the state, so that isn't mistaken for an edit. */
let followed = false

// One transaction at a time, each comparing the state when it starts.
let writes: Promise<unknown> = Promise.resolve()
function inTurn<T>(write: () => Promise<T>): Promise<T> {
  const turn = writes.then(write)
  writes = turn.catch(() => {})
  return turn
}

// Tells other tabs to read what this one stored.
const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('wcs-sequence-planner:local')
const announce = () => channel?.postMessage('stored')

/** Store this tab's edits and show other tabs' newer versions. */
async function flush(older = false): Promise<void> {
  clearTimeout(saveTimer)
  if (wiped) return
  try {
    await inTurn(async () => {
      if (wiped) return
      happened({ type: 'send' })
      if (await storage.sync(state, older)) announce()
      happened({ type: 'stored' })
    })
  } catch (error) {
    console.error('Saving failed', error)
    keptAside.value = storage.writePendingSave(state)
    happened({ type: 'fail', why: '' })
    if (edits.value.at !== 'failed') return
    // It can work again without another edit, such as once there is space.
    clearTimeout(saveTimer)
    saveTimer = setTimeout(flush, retryDelay(edits.value.failures))
  }
}

function scheduleSave() {
  if (wiped) return
  if (followed) {
    followed = false
    if (storage.unchanged(state)) return
  }
  happened({ type: 'edit' })
  clearTimeout(saveTimer)
  saveTimer = setTimeout(flush, timings.saveHere)
}

let loading: Promise<void> | null = null
export function loadStore(): Promise<void> {
  loading ??= (async () => {
    try {
      if (await storage.load(state)) announce()
      navigator.storage?.persist?.().catch(() => {})
    } catch (error) {
      if (error instanceof PendingSaveRecovery) {
        pendingSaveRecovery.value = error
        if (error.cause) console.error('Loading failed', error.cause)
      } else console.error('Loading failed', error)
      readFailed.value = true
      state.breakdowns = []
      state.library = []
      state.folders = []
      // Don't save over (or snapshot over) data we merely failed to read.
      state.loaded = true
      return
    }
    state.loaded = true
    followed = false
    watch(() => [state.breakdowns, state.library, state.folders], scheduleSave, { deep: true })
    const onHide = () => {
      if (!isUnsaved(edits.value) || wiped) return
      storage.writePendingSave(state)
      void flush()
    }
    window.addEventListener('pagehide', onHide)
    // The browser's own question, only if closing the tab would lose something.
    window.addEventListener('beforeunload', event => {
      if (isUnsaved(edits.value) && !wiped && !storage.writePendingSave(state)) event.preventDefault()
    })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') onHide()
      // Tabs running an older version don't announce their saves.
      else void flush(true)
    })
    channel?.addEventListener('message', () => void flush())
  })()
  return loading
}

/* ---------- Breakdowns ---------- */

/** Slugs a Breakdown had earlier in this session, so a URL that was just replaced still resolves. */
const formerSlugs = new Map<string, string>()

/** The key in the address bar, and the Breakdown it stands for if that was decided by what is on screen. */
let shownKey: string | undefined
const shown = shallowRef<{ key: string; id: string }>()

/** Tell the store which key the page shows. */
export function showBreakdown(key: string | undefined) {
  if (key === shownKey) return
  shownKey = key
  shown.value = undefined
}

/**
 * Another tab's change can give the URL on screen to a different Breakdown, one that
 * took the same name first. Stay with the one the user was looking at until the
 * address bar has its new URL.
 */
function keepShown(update: () => void) {
  const open = shownKey === undefined ? undefined : findBreakdown(shownKey)
  update()
  followed = true
  if (open && state.breakdowns.includes(open) && findBreakdown(shownKey!) !== open) shown.value = { key: shownKey!, id: open.id }
}

/** Whether this Breakdown is exactly as stored, so a change on screen came from storage and is not an edit. */
export const isStored = (breakdown: Breakdown) => storage.isStored(breakdown)

/** The Breakdown a URL points at: by its slug (ignoring case), its id, or a slug it had before. */
export function findBreakdown(key: string): Breakdown | undefined {
  return (
    (shown.value?.key === key ? state.breakdowns.find(p => p.id === shown.value!.id) : undefined) ??
    state.breakdowns.find(p => p.slug && sameSlug(p.slug, key)) ??
    state.breakdowns.find(p => p.id === key) ??
    state.breakdowns.find(p => p.id === formerSlugs.get(key.toLowerCase()))
  )
}

/** Whether the page on screen is about this Breakdown. */
export const isShown = (breakdown: Breakdown) => shownKey !== undefined && findBreakdown(shownKey) === breakdown

/** Change a Breakdown's URL by hand. The caller checks `slugInUse` first. */
export function setSlug(breakdown: Breakdown, slug: string): void {
  if (breakdown.slug) formerSlugs.set(breakdown.slug.toLowerCase(), breakdown.id)
  breakdown.slug = slug
}

/** What goes in the URL for a Breakdown. */
export const routeKey = (breakdown: Breakdown): string => breakdown.slug ?? breakdown.id

/** Whether another Breakdown already uses this slug (ignoring case). */
export function slugInUse(slug: string, except?: Breakdown): boolean {
  return state.breakdowns.some(p => p !== except && p.slug != null && sameSlug(p.slug, slug))
}

const otherSlugs = (breakdown: Breakdown) => state.breakdowns.filter(p => p !== breakdown && p.slug).map(p => p.slug!)

/** Give a Breakdown its URL from its title, the first time it has a real name. Returns whether it got one. */
export function nameSlug(breakdown: Breakdown): boolean {
  if (breakdown.slug || !isNamed(breakdown.title)) return false
  breakdown.slug = uniqueSlug(slugify(breakdown.title), otherSlugs(breakdown))
  return true
}

export function createBreakdown(fields: Parameters<typeof makeBreakdown>[0] = {}): Breakdown {
  const breakdown = makeBreakdown({ title: DEFAULT_TITLE, ...fields })
  state.breakdowns.unshift(breakdown)
  begun.add(breakdown)
  return state.breakdowns[0]
}
/** Those that this page created. After a reload they are ordinary ones. */
const begun = new WeakSet<Breakdown>()
export const begunHere = (breakdown: Breakdown) => begun.has(toRaw(breakdown))
/** Nothing of the user's is in it. A URL counts, because only a title or the user gives it one. */
export const isEmpty = (breakdown: Breakdown) => !hasInput(breakdown) && !breakdown.slug
/** There is nothing to bring back, so it doesn't go to the trash. */
export function dropEmpty(breakdown: Breakdown) {
  if (isEmpty(breakdown) && state.breakdowns.includes(breakdown)) state.breakdowns.splice(state.breakdowns.indexOf(breakdown), 1)
}

export function duplicateBreakdown(breakdown: Breakdown): Breakdown {
  const copy = duplicateContent(breakdown, breakdown.folder)
  state.breakdowns.splice(state.breakdowns.indexOf(breakdown) + 1, 0, copy)
  nameSlug(copy)
  return copy
}

export function copySegment(segment: Segment): Segment {
  return { ...clone(segment), id: newId() }
}

/* ---------- folders ---------- */

/** Every folder in use. A new path can come from a Breakdown alone. Storage adds the folder's own record. */
const folderPaths = () => [...state.folders.map(folder => folder.path), ...state.breakdowns.flatMap(item => item.folder ? [item.folder] : [])]
export const foldersIn = (parent: FolderPath) => childFolders(parent, folderPaths())
/** `path` as far as its folders exist. Another tab can have moved the rest. */
export const existingFolder = (path: FolderPath) => existingPart(path, folderPaths())

/** Make sure these folders exist, reusing those that do. Returns the path as they are spelled. */
function ensureFolder(path: FolderPath): string[] {
  const result = spelled(path, folderPaths())
  for (let length = 1; length <= result.length; length++) {
    const part = result.slice(0, length)
    if (!state.folders.some(folder => samePath(folder.path, part))) state.folders.push({ id: newId(), path: part })
  }
  return result
}

const nameTaken = (name: string) => new UserFacingError('There is already a folder named “' + name + '” here.')

export function createFolder(parent: FolderPath, name: string): void {
  const path = [...parent, name.trim()]
  if (samePath(existingFolder(path), path)) throw nameTaken(name.trim())
  ensureFolder(path)
}

/** Put a Breakdown in a folder. Its content and the time it was edited stay as they are. */
export function moveBreakdown(breakdown: Breakdown, to: FolderPath): void {
  if (to.length) breakdown.folder = ensureFolder(to)
  else delete breakdown.folder
}

/** Move a folder with everything in it. Returns its new path. */
export function moveFolder(from: FolderPath, to: FolderPath): string[] {
  const name = from.at(-1)!
  if (isInside(to, from)) throw new UserFacingError('Choose a folder outside “' + name + '”.')
  if (foldersIn(to).some(path => samePath(path, [...to, name]))) throw nameTaken(name)
  const target = [...ensureFolder(to), name]
  const moved = (path: FolderPath) => [...target, ...path.slice(from.length)]
  for (const folder of state.folders) if (isInside(folder.path, from)) folder.path = moved(folder.path)
  for (const item of state.breakdowns) if (item.folder && isInside(item.folder, from)) item.folder = moved(item.folder)
  return target
}

/* ---------- trash, and choosing between two versions ---------- */

/** Delete, restore or choose in one transaction with the edits of this tab, and show the result. */
async function changeStored(change: ExtraChange) {
  const failed = () => new UserFacingError('This browser could not store the change. Check browser storage and retry.')
  if (readFailed.value || wiped) throw failed()
  try {
    await inTurn(async () => {
      if (wiped) throw failed()
      if (await storage.sync(state, false, change)) announce()
    })
  } catch (error) {
    console.error('Changing stored data failed', error)
    throw failed()
  }
}

/** Keep one of two versions, if both are still what the user compared. The other one goes. */
export async function chooseVersion({ id, of, record }: Choice, waiting: boolean) {
  let done = false
  await changeStored((values, knows) => {
    done = choose(values, id, waiting, { waiting: record.revision, stored: revision => knows(of, revision) })
  })
  if (!done) throw new UserFacingError('It changed in another tab since, so nothing was replaced. Compare the versions again.')
}

/** Something deleted here. */
export interface Deletion {
  /** Its entry in the trash. */
  id: string
  /** It can't be undone in place any more, so what was kept for that is let go. */
  settle(): void
}

/** Move a Breakdown, or a folder with everything in it, to this browser's trash. */
export async function trashLocal(item: Breakdown | FolderPath): Promise<Deletion> {
  const id = newId()
  const folder = 'length' in item
  const inside = folder ? state.breakdowns.filter(other => other.folder && isInside(other.folder, item)) : [item]
  const ids = inside.map(({ id }) => id)
  const settle = () => ids.forEach(id => {
    undoable.delete(id)
    if (!state.breakdowns.some(item => item.id === id)) void releaseLocalVideo(id)
  })
  ids.forEach(id => undoable.add(id))
  let done = false
  try {
    await changeStored((values, knows) => {
      done = folder ? trashFolder(values, item, id) : trashBreakdown(values, item.id, revision => knows(item.id, revision), id)
    })
    if (!done) throw new UserFacingError('It changed in another tab. Check it, then delete it again.')
  } catch (error) {
    settle()
    throw error
  }
  return { id, settle }
}

/** Put it back. `undo` changes nothing if another tab restored it, or edits it, since. */
export async function restoreLocal(id: string, undo = false): Promise<{ folder: string[]; moved: boolean }> {
  let result: ReturnType<typeof restoreEntry>
  await changeStored(values => { result = restoreEntry(values, id, undo) })
  if (!result) throw new UserFacingError('It was edited, restored or deleted forever in another tab since, so nothing was changed.')
  return result
}

export const deleteLocalForever = (id: string) => changeStored(values => { deleteForever(values, id) })

/* ---------- library ---------- */

export function addMove(name: string): Move | null {
  const trimmed = name.trim()
  if (!trimmed) return null
  const existing = state.library.find(e => e.name.trim().toLowerCase() === trimmed.toLowerCase())
  if (existing) return existing
  const entry = { id: newId(), name: trimmed }
  state.library.push(entry)
  return entry
}

export function segmentFromMove(entry: Move): Segment {
  return makeSegment({ title: entry.name })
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
    await inTurn(() => storage.reset())
    // Its Breakdowns are gone, and so are the video files it kept.
    await clearWork().catch(() => {})
    happened({ type: 'settle' })
    announce()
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
  result.breakdowns.forEach(({ id, folder }) => {
    if (folder) state.breakdowns.find(item => item.id === id)!.folder = ensureFolder(folder)
  })
  result.folders.forEach(ensureFolder)
  const before = state.library.length
  result.library.forEach(e => addMove(e.name))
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
      if (wiped) throw failed()
      nameSlug(copy)
      if (copy.folder) copy.folder = spelled(copy.folder, folderPaths())
      const stored = await storage.add(copy)
      announce()
      // Before the next queued write compares the state.
      state.breakdowns.unshift(stored.breakdown)
      state.folders.push(...stored.folders)
      followed = true
      return state.breakdowns[0]
    })
  } catch (error) {
    if (!started) throw error
    console.error('Saving a local copy failed', error)
    throw failed()
  }
}

export async function removeSavedLocal(original: Breakdown, saved: Breakdown, current: () => boolean) {
  const matches = () => !wiped && !isUnsaved(edits.value) && !readFailed.value && current()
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
    announce()
    // Before the next queued write compares the state.
    state.breakdowns.splice(state.breakdowns.indexOf(original), 1)
    followed = true
    return true
  })
}
