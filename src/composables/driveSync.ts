import { computed, ref, shallowRef, watch } from 'vue'
import type { DriveFile } from '../lib/drive/drive'
import { AccessLost } from '../lib/drive/driveErrors'
import { DraftStorageFull, driveDraft, noteWritten, peekDraft, storeDraft, takeDraft, writtenHere, type DriveDraft } from '../lib/drive/driveDraft'
import { leasedDrive, type EditLease } from '../lib/drive/editLease'
import { EditingDenied, openDocument, RevisionChanged, saveEdits } from '../lib/drive/driveDocuments'
import { createDocument, type ConfirmShared, type Created } from '../lib/drive/driveCreate'
import { isUnsaved, next as after, saved, type EditEvent, type EditState } from '../lib/breakdown/editState'
import { retryDelay } from '../lib/retry'
import { hasInput } from '../lib/breakdown/seed'
import type { NewDocument } from '../lib/drive/driveDraft'
import { explain, UserFacingError } from '../lib/userFacingError'
import { timings } from '../lib/timings'
import type { Breakdown } from '../lib/breakdown/types'
import type { Workspace } from './drive'

type Snapshot = { file: DriveFile; breakdown: Breakdown }
type Target = Pick<Workspace, 'drive' | 'account' | 'signal' | 'documents' | 'breakdowns'>
/** A Breakdown that Drive has no file for yet. The first save with input creates it. */
export interface Creation { doc: NewDocument; confirmShared: ConfirmShared; created: (result: Created) => void }
type Session = { target: Target; signal: AbortSignal }

/*
 * Edits of one Breakdown in Drive: what is on screen, the draft that keeps the edits in this browser, and what Drive
 * has. The states that edits go through are in `editState.ts`. Drive can't check and write in one step, as the database
 * of this browser does, so an upload is recognized by its checksum when its answer is lost.
 *
 * It lives as long as there is something to save, and that can be longer than a page (`driveEdits.ts`) and than a
 * connection: `detach` when that ends, `attach` when the same account is back.
 */

/** With `exclusive`, only a tab that was given a lease reads the stored draft, edits and saves. */
export function useDriveSync(onRemoteChange: (before: Breakdown, after: Breakdown) => void, exclusive = false) {
  const breakdown = ref<Breakdown>()
  const file = shallowRef<DriveFile>()
  const draft = shallowRef<DriveDraft>()
  const unavailableDraft = ref(false)
  /** Whether this tab may edit now. Others show what is in Drive. */
  const owned = ref(!exclusive)
  const editable = computed(() => !!file.value?.capabilities?.canEdit && (!!draft.value || !owned.value))
  const owner = ref('')
  const state = shallowRef<EditState>(saved)
  function happened(event: EditEvent) {
    state.value = after(state.value, event)
  }
  const dirty = computed(() => isUnsaved(state.value))
  const conflict = computed(() => state.value.at === 'twoVersions')
  const saving = computed(() => state.value.at === 'saving')
  /** Why the last try didn't work, also during the next one. */
  const failure = computed(() => 'why' in state.value ? state.value.why : '')
  /** Whether the app tries again by itself. */
  const retrying = computed(() => state.value.at === 'failed' || state.value.at === 'saving')
  /** Edits from an earlier visit, while the user has yet to recover or abandon them. */
  const leftBehind = computed(() => state.value.at === 'leftBehind')
  const deciding = ref(false)
  // A poll may advance confirmed while the draft still derives from an older file.
  let baseHash: string | undefined
  /** `baseHash` when the versions began to compete. */
  const based = ref<string>()
  let sentHash: string | undefined
  const durable = ref(false)
  const warning = ref('')
  const refreshError = ref('')
  /** Counts versions that were put back into draft storage. */
  const rescued = ref(0)
  /** An upload by the tab this draft came from, which can still land after a newer save. */
  let late: string | undefined
  /** Set while Drive has no file for this Breakdown. `file` then describes the one it will get. */
  const absent = shallowRef<Creation>()
  /** The user didn't agree to a shared folder. Only an explicit save asks again. */
  let declined = false
  /** The title is being typed. Nothing is sent by itself until it is left. */
  let paused = false
  let session: Session | undefined
  /** The session as it is without a lease. */
  let reader: Session | undefined
  let held: EditLease | undefined
  let unreadable = false
  /** What Drive has, as far as this tab knows. */
  const confirmed = shallowRef<Snapshot>()
  /** The version in Drive that competes with the one here, once it was read. */
  const theirs = computed(() => conflict.value && confirmed.value?.file.sha256Checksum !== based.value ? confirmed.value?.breakdown : undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading: symbol | undefined
  let retryRequested = false

  function stop() {
    unavailableDraft.value = false
    clearTimeout(timer)
    reading = undefined
    session = reader = undefined
    retryRequested = false
    late = undefined
    deciding.value = false
    file.value = undefined
    refreshError.value = ''
    if (dirty.value) happened({ type: 'goOn' })
    else {
      happened({ type: 'settle' })
      breakdown.value = undefined
      owner.value = warning.value = ''
      draft.value = undefined
    }
  }

  function persist(next?: Breakdown) {
    try {
      noteWritten(owner.value, file.value?.id, !!next)
      if (!draft.value?.replace(next, baseHash, sentHash)) {
        warning.value = 'Another tab changed this draft. Check that tab before leaving.'
        return false
      }
      warning.value = ''
      return true
    } catch {
      warning.value = next ? 'Draft storage failed. Keep this tab open and retry saving.'
        : 'Saved, but the browser could not remove the draft. Check Drive before reopening.'
      return false
    }
  }

  function schedule(wait = timings.saveInDrive) {
    clearTimeout(timer)
    if (!owned.value || paused) return
    timer = setTimeout(autosave, wait)
  }

  function pause() {
    paused = true
    clearTimeout(timer)
  }
  function resume() {
    if (!paused) return
    paused = false
    if (dirty.value && !deciding.value) void autosave()
  }

  // Replacing the whole model is hydration. Only in-place changes are edits.
  const content = (of?: Breakdown) => JSON.stringify({ ...of, updatedAt: 0 })
  const model = () => [breakdown.value, content(breakdown.value)] as const
  watch(model, ([next, content], [before, previous]) => {
    if (!next || next !== before || content === previous || !file.value) return
    if (!owned.value) {
      // Something started while this tab was editing finished too late. View shows what is in Drive.
      if (!dirty.value && confirmed.value) breakdown.value = structuredClone(confirmed.value.breakdown)
      return
    }
    if (!editable.value) return
    next.updatedAt = Date.now()
    if (!dirty.value) {
      baseHash = file.value?.sha256Checksum
      sentHash = undefined
    }
    const creation = absent.value
    if (creation && !saving.value && !creation.doc.hashes.length && !hasInput(next, creation.doc.video)) {
      // Everything entered was removed again.
      clearTimeout(timer)
      happened({ type: 'settle' })
      persist()
      return
    }
    happened({ type: 'edit' })
    durable.value = persist(next)
    schedule()
  })

  function accept(snapshot: Snapshot) {
    confirmed.value = snapshot
    file.value = snapshot.file
    breakdown.value = structuredClone(snapshot.breakdown)
  }

  // An earlier upload may have landed without its response. Only that exact
  // payload can advance the base while the newer draft remains unsaved.
  function recognizeUpload(hash?: string) {
    if (!sentHash || hash !== sentHash) return false
    baseHash = sentHash
    sentHash = late = undefined
    happened({ type: 'goOn' })
    durable.value = persist(breakdown.value)
    return true
  }

  function start(target: Target, signal: AbortSignal, remote: Snapshot, lease?: EditLease, creation?: Creation) {
    const account = target.account.permissionId
    if (dirty.value && (owner.value !== account || confirmed.value?.file.id !== remote.file.id)) return
    session = reader = { target, signal }
    absent.value = creation
    declined = false
    owner.value = account
    if (lease) own(lease)
    reconcile(remote, true)
  }

  /** The connection ended. The account can come back, so everything stays on screen, and edits go to the draft. */
  function detach() {
    session = reader = undefined
    clearTimeout(timer)
    invalidateRead()
    refreshError.value = ''
    deciding.value = retryRequested = false
    if (saving.value || state.value.at === 'failed') happened({ type: 'goOn' })
  }

  /** The same account is connected again. Go on from what is here. */
  function attach(target: Target, signal: AbortSignal) {
    // The page came back while its edits were still being saved. That save goes on.
    if (session && reader?.signal === signal) return reconnect()
    // The answer to a save over the last connection is never heard.
    if (saving.value) happened({ type: 'goOn' })
    session = reader = { target, signal }
    if (held && !held.signal.aborted) own(held)
    reconnect()
  }

  function own(lease: EditLease) {
    if (!reader) return
    const { target, signal } = reader
    held = lease
    owned.value = true
    session = {
      target: { ...target, account: target.account, documents: target.documents, breakdowns: target.breakdowns, drive: leasedDrive(target.drive, lease) },
      signal: AbortSignal.any([signal, lease.signal]),
    }
    // Edits that storage refused earlier need an entry again before anything is done with them.
    if (dirty.value && !durable.value) durable.value = persist(breakdown.value)
  }

  /**
   * Start editing with a lease, from what Drive and this browser hold now. Without `remote`, Drive couldn't be read.
   * `arriving`: no other tab handed its edits over, so a draft that is there was left behind.
   */
  function claim(lease: EditLease, remote?: Snapshot, arriving = false) {
    if (!reader || !confirmed.value) return
    invalidateRead()
    own(lease)
    // Another tab created it meanwhile.
    if (remote) absent.value = undefined
    const before = breakdown.value
    reconcile(remote ?? confirmed.value, arriving)
    if (before && breakdown.value && JSON.stringify(before) !== JSON.stringify(breakdown.value)) onRemoteChange(before, breakdown.value)
  }

  /**
   * Stop editing. Another tab may do so from now on. Edits that are in browser storage
   * are its business. Ones that aren't stay here, unsaved, until the user takes editing
   * back or discards them.
   */
  function relinquish() {
    if (!exclusive || !owned.value) return
    clearTimeout(timer)
    invalidateRead()
    session = reader
    held = undefined
    owned.value = deciding.value = retryRequested = false
    if (saving.value) happened({ type: 'goOn' })
    if (dirty.value && !durable.value) {
      durable.value = persist(breakdown.value)
      if (!durable.value) {
        warning.value = 'These edits are only in this tab, because the browser could not store them. Choose Edit here to save them.'
        return
      }
    }
    draft.value = undefined
    // Without this, Edit would do nothing and not say why.
    if (!unreadable) warning.value = ''
    if (!dirty.value) return
    happened({ type: 'settle' })
    const before = breakdown.value
    breakdown.value = confirmed.value && file.value && structuredClone(confirmed.value.breakdown)
    if (!breakdown.value) owner.value = ''
    if (before && breakdown.value) onRemoteChange(before, breakdown.value)
  }

  /** Finish the save that is running, or try one. Gives up after `limit`. */
  async function settle(limit: number) {
    paused = false
    clearTimeout(timer)
    let expired: ReturnType<typeof setTimeout> | undefined
    const finished = async () => {
      if (saving.value) await new Promise<void>(resolve => {
        const unwatch = watch(saving, busy => { if (!busy) { unwatch(); resolve() } })
      })
      await autosave()
    }
    await Promise.race([finished(), new Promise(resolve => { expired = setTimeout(resolve, limit) })])
    clearTimeout(expired)
  }

  /** `arriving`: the user comes to this Breakdown now. A draft that isn't from this tab then waits for their answer. */
  function reconcile(remote: Snapshot, arriving = false) {
    const account = owner.value
    // Before the stored draft is read, so that a version brought back is that draft.
    const newer = replacedByLateSave(remote)
    confirmed.value = remote
    if (newer) overwritten(newer)
    if (leftBehind.value) happened({ type: 'settle' })
    if (!dirty.value && owned.value) {
      if (unreadable) warning.value = ''
      unreadable = false
      try {
        draft.value = held ? takeDraft(account, remote.file.id, held.id, remote.file.sha256Checksum) : driveDraft(account, remote.file.id)
        if (draft.value.breakdown) {
          baseHash = draft.value.baseHash
          sentHash = late = draft.value.sentHash
          // Changed in Drive too, or not there at all: the user decides about more than whether to recover it.
          const competes = !baseHash || ![baseHash, sentHash].includes(remote.file.sha256Checksum)
          if (arriving && !absent.value && !competes && !writtenHere(account, remote.file.id)
            && content(draft.value.breakdown) !== content(remote.breakdown)) {
            accept(remote)
            draft.value.create = undefined
            return happened({ type: 'find' })
          }
          takeUp(draft.value.breakdown)
        }
      } catch (cause) {
        draft.value = undefined
        unreadable = true
        warning.value = cause instanceof DraftStorageFull ? cause.message : 'Cannot read the browser draft. Check browser storage and reopen to edit.'
      }
    }
    // The stored one also knows what other tabs sent.
    if (absent.value && draft.value) absent.value = { ...absent.value, doc: draft.value.create ??= absent.value.doc }
    else if (draft.value) draft.value.create = undefined
    file.value = remote.file
    if (late === remote.file.sha256Checksum) late = undefined
    if (!dirty.value || JSON.stringify(breakdown.value) === JSON.stringify(remote.breakdown)) {
      if (dirty.value) persist()
      happened({ type: 'settle' })
      accept(remote)
    } else {
      recognizeUpload(remote.file.sha256Checksum)
      if (!absent.value && (!baseHash || baseHash !== remote.file.sha256Checksum)) compete()
      else if (conflict.value) happened({ type: 'goOn' })
      if (editable.value && !conflict.value) schedule()
    }
  }

  function takeUp(edits: Breakdown) {
    breakdown.value = edits
    happened({ type: 'edit' })
    durable.value = true
    // They are this tab's from now on, also for the next one it hands them to. If that can't be stored, that one asks.
    try { draft.value?.replace(edits, baseHash, sentHash) } catch { /* still stored as it was */ }
    noteWritten(owner.value, file.value?.id ?? confirmed.value?.file.id, true)
  }
  function compete() {
    clearTimeout(timer)
    based.value = baseHash
    happened({ type: 'compete' })
  }

  /** The user's answer about edits from an earlier visit. Until then nothing of them is sent, shown or removed. */
  function recover() {
    const before = breakdown.value
    const edits = draft.value?.breakdown
    if (!leftBehind.value || !edits || !file.value) return
    happened({ type: 'settle' })
    baseHash = draft.value!.baseHash
    sentHash = late = draft.value!.sentHash
    takeUp(edits)
    recognizeUpload(file.value.sha256Checksum)
    // What Drive has can have changed while the question was open.
    if (baseHash !== file.value.sha256Checksum) compete()
    else if (editable.value) schedule()
    if (before) onRemoteChange(before, edits)
  }
  function abandon() {
    if (!leftBehind.value || !draft.value) return
    try {
      if (draft.value.replace()) happened({ type: 'settle' })
      else warning.value = 'Another tab changed this draft, so it was kept.'
    } catch {
      warning.value = 'Could not remove the unsaved work. Check browser storage and retry.'
    }
  }

  function restrict(cause: unknown) {
    if (cause instanceof AccessLost) {
      if (file.value) session?.target.documents.forget(file.value.id)
      stop()
    } else if (cause instanceof EditingDenied && file.value) {
      file.value = { ...file.value, capabilities: { ...file.value.capabilities, canEdit: false } }
    }
    return cause instanceof AccessLost || cause instanceof EditingDenied
  }

  function reconnect() {
    if (paused) return
    if (saving.value) retryRequested = true
    else if (dirty.value && editable.value) void autosave()
    else void refresh()
  }

  function save() {
    declined = false
    return autosave()
  }
  /** Whether another tab changed the draft. With a lease none can, so storage that can't be read doesn't matter then. */
  function draftReplaced() {
    if (!draft.value) return true
    try {
      return !draft.value.current()
    } catch (cause) {
      if (held) return false
      throw new UserFacingError('The browser can’t read its storage.', { cause })
    }
  }

  async function autosave() {
    if (!conflict.value && !declined && !leftBehind.value) await write(baseHash)
  }

  async function write(expectedHash?: string) {
    const active = session
    const ref = file.value
    if (!active || active.signal.aborted || !ref || !editable.value || !owned.value || !dirty.value || saving.value || deciding.value) return
    clearTimeout(timer)
    reading = undefined
    const snapshot: Breakdown = JSON.parse(JSON.stringify(breakdown.value))
    const creation = absent.value
    if (creation && !creation.doc.hashes.length && !hasInput(snapshot, creation.doc.video)) {
      happened({ type: 'settle' })
      persist()
      return
    }
    // Changed and changed back. Drive has exactly this, so there is nothing to send.
    const known = confirmed.value
    if (!creation && known && !sentHash && baseHash && expectedHash === baseHash && known.file.sha256Checksum === baseHash
      && content(known.breakdown) === content(snapshot)) {
      breakdown.value!.updatedAt = known.breakdown.updatedAt
      happened({ type: 'settle' })
      persist()
      return
    }
    happened({ type: 'send' })
    let replaced = false
    try {
      replaced = draftReplaced()
      if (replaced) {
        durable.value = false
        throw new UserFacingError('Draft changed in another tab. Check that tab before retrying.')
      }
      const sending = (hash: string) => {
        if (session !== active) throw new Error('Save cancelled')
        sentHash = hash
        creation?.doc.hashes.push(hash)
        // The originating tab may close before Drive accepts the upload.
        durable.value = persist(breakdown.value)
      }
      let result: DriveFile
      let landed = snapshot
      if (creation) {
        const { target: { drive, account }, signal } = active
        const made = await createDocument({ drive, account, signal }, creation.doc, snapshot, creation.confirmShared, sending)
        if (session !== active || active.signal.aborted) return
        declined = !made
        if (!made) throw new UserFacingError('Not saved to Drive, because others can see the folder. Save changes asks again.')
        result = made.file
        landed = made.breakdown
        absent.value = draft.value!.create = undefined
        creation.created(made)
        if (made.changed) {
          confirmed.value = { file: result, breakdown: landed }
          file.value = result
          baseHash = sentHash = undefined
          compete()
          durable.value = persist(breakdown.value)
          return
        }
      } else {
        result = await saveEdits(active.target.drive, ref, snapshot, active.signal, expectedHash, sending, known?.breakdown.title)
        if (session !== active || active.signal.aborted) return
      }
      // An earlier try can have landed with less than there is now.
      const behind = landed !== snapshot && JSON.stringify(landed) !== JSON.stringify(snapshot)
      active.target.documents.remember(result, landed)
      confirmed.value = { file: result, breakdown: landed }
      file.value = result
      refreshError.value = ''
      baseHash = result.sha256Checksum
      sentHash = undefined
      happened({ type: 'stored', behind })
      if (dirty.value) {
        durable.value = persist(breakdown.value)
        schedule()
      } else persist()
    } catch (cause) {
      if (session !== active || active.signal.aborted) return
      if (cause instanceof RevisionChanged) {
        // The next save can reach preflight before the next poll. Reading it back tells.
        if (sentHash && cause.currentHash === sentHash) happened({ type: 'goOn' })
        else compete()
        await refresh()
        if (session === active && dirty.value && !conflict.value) schedule()
        return
      }
      const why = explain(cause) ?? 'Google Drive didn’t confirm the save.'
      // Without a file there is no access to lose.
      if ((!absent.value && restrict(cause)) || declined || replaced) return happened({ type: 'refuse', why })
      happened({ type: 'fail', why })
      schedule(retryRequested || state.value.at !== 'failed' ? undefined : retryDelay(state.value.failures))
    } finally {
      if (session === active) retryRequested = false
    }
  }

  // A failed open may still have a draft. Never display its content or
  // schedule it until a successful read under the same account.
  function unavailable(account: string, id: string, lease?: EditLease) {
    if (dirty.value) return
    unavailableDraft.value = false
    try {
      // Without a lease this only finds out whether there is one.
      const stored = lease ? takeDraft(account, id, lease.id) : exclusive ? peekDraft(account, id) : driveDraft(account, id)
      if (stored.breakdown) {
        draft.value = stored
        unavailableDraft.value = true
      }
    } catch {
      warning.value = 'Cannot read the browser draft. Check browser storage and retry.'
    }
  }

  async function resolveDraft(action: 'discard' | 'overwrite', confirm: () => Promise<boolean>) {
    if (saving.value || deciding.value || (!dirty.value && !unavailableDraft.value)) return
    const entry = draft.value
    const active = session
    if (!entry || (action === 'overwrite' && (!conflict.value || !editable.value))) return
    clearTimeout(timer)
    invalidateRead()
    deciding.value = true
    const accepted = await confirm()
    if (!deciding.value || session !== active || active?.signal.aborted) return
    deciding.value = false
    if (!accepted) {
      if (dirty.value && !conflict.value && editable.value) schedule()
      return
    }
    if (action === 'overwrite') {
      // What the user saw, so anything newer is asked about again.
      await write(confirmed.value?.file.sha256Checksum)
      return
    }
    try {
      if (!entry.replace()) {
        warning.value = 'Another tab changed this draft. Its copy was kept. Reopen to review it.'
        draft.value = undefined
      } else warning.value = ''
    } catch {
      warning.value = 'Could not discard the draft. Check browser storage and retry.'
      return
    }
    unavailableDraft.value = false
    happened({ type: 'settle' })
    if (confirmed.value && file.value) {
      const before = breakdown.value
      breakdown.value = structuredClone(confirmed.value.breakdown)
      if (before) onRemoteChange(before, confirmed.value.breakdown)
      await refresh()
    } else {
      breakdown.value = undefined
      owner.value = ''
    }
  }

  /** This tab's newer version, if `remote` is the previous tab's late upload on top of it. Reported once. */
  function replacedByLateSave(remote: Snapshot) {
    const known = confirmed.value
    if (dirty.value || !late || !known || remote.file.sha256Checksum !== late || known.file.sha256Checksum === late) return
    late = undefined
    return known
  }

  /**
   * The previous tab's upload landed after this tab's newer save and replaced it. Drive
   * has no conditional write to prevent that. Bring the newer version back as a draft.
   */
  function overwritten(newer: Snapshot) {
    if (!session) return
    try {
      storeDraft(owner.value, newer.file.id, newer.breakdown, newer.file.sha256Checksum)
      noteWritten(owner.value, newer.file.id, true)
      rescued.value++
      warning.value = 'A late save from another tab replaced your newer version in Drive. Yours is kept as a draft.'
    } catch {
      warning.value = 'A late save from another tab replaced your newer version in Drive, and the browser could not keep a copy.'
    }
  }

  function invalidateRead() {
    reading = undefined
  }

  async function refresh() {
    const active = session
    const ref = file.value
    if (!active || active.signal.aborted || !ref || absent.value || reading || saving.value || deciding.value) return
    const request = reading = Symbol()
    try {
      const remote = await openDocument(active.target.drive, ref, active.signal, confirmed.value)
      if (reading !== request || active.signal.aborted) return
      const regained = !editable.value && remote.file.capabilities?.canEdit
      file.value = remote.file
      refreshError.value = ''
      // A lost response can be confirmed by reading the exact revision back.
      if (dirty.value && JSON.stringify(remote.breakdown) === JSON.stringify(breakdown.value)) {
        clearTimeout(timer)
        happened({ type: 'settle' })
        persist()
      }
      if (dirty.value && recognizeUpload(remote.file.sha256Checksum)) {
        if (editable.value) schedule()
      } else if (dirty.value && baseHash && baseHash !== remote.file.sha256Checksum) compete()
      const newer = replacedByLateSave(remote)
      if (remote.breakdown !== confirmed.value?.breakdown) {
        active.target.documents.remember(remote.file, remote.breakdown)
        if (!dirty.value && JSON.stringify(remote.breakdown) !== JSON.stringify(breakdown.value)) {
          const before = breakdown.value
          accept(remote)
          if (before) onRemoteChange(before, remote.breakdown)
        }
      }
      confirmed.value = remote
      if (newer) overwritten(newer)
      if (regained && dirty.value && !conflict.value) {
        happened({ type: 'goOn' })
        schedule()
      }
    } catch (cause) {
      if (reading !== request || active.signal.aborted) return
      restrict(cause)
      refreshError.value = explain(cause) ?? 'Updates unavailable. Check your connection.'
    } finally {
      if (reading === request) invalidateRead()
    }
  }

  return { breakdown, file, editable, owner, state, dirty, durable, saving, failure, retrying, warning, refreshError, theirs, leftBehind,
    absent, pause, resume, owned, rescued, start, attach, detach, claim, relinquish, settle, stop, accept, snapshot: () => confirmed.value, save, refresh, reconnect,
    invalidateRead, conflict, deciding, resolveDraft, recover, abandon, unavailable, unavailableDraft }
}
