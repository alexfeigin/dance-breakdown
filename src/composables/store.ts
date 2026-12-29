import { computed, ref, shallowRef, watch } from 'vue'
import { browserLocalStore, type ExtraChange } from '../lib/local/localStore'
import { PendingSaveRecovery } from '../lib/local/pendingSaves'
import { isInside, spelled, type FolderPath } from '../lib/breakdown/folders'
import type { Breakdown } from '../lib/breakdown/types'
import { newId } from '../lib/ids'
import { timings } from '../lib/timings'
import { UserFacingError } from '../lib/userFacingError'
import { isUnsaved, next, saved, type EditEvent, type EditState } from '../lib/breakdown/editState'
import { retryDelay } from '../lib/retry'
import { asBreakdowns, choose, type Choice } from '../lib/local/localChoices'
import { deleteForever, restoreEntry, trashBreakdown, trashFolder, type TrashedItem } from '../lib/local/localTrash'
import { clearWork } from '../lib/drive/workStore'
import { tell } from './messages'
import { releaseLocalVideo } from './localVideos'
import { state } from './localState'
import { keepShown, nameSlug } from './localUrls'
import { folderPaths } from './localFolders'

export type SaveStatus = 'loading' | 'saving' | 'saved' | 'error'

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
  applying: update => { keepShown(update); followed = true },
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

/** Whether this Breakdown is exactly as stored, so a change on screen came from storage and is not an edit. */
export const isStored = (breakdown: Breakdown) => storage.isStored(breakdown)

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

export async function deleteLocalForever(id: string) {
  let gone = false
  await changeStored(values => { gone = deleteForever(values, id) })
  if (!gone) throw new UserFacingError('A newer version of the app changed it, so it wasn’t deleted. Reload the page.')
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

/* ---------- whole Breakdowns that arrive or leave ---------- */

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
