import { computed, ref, shallowRef, watch } from 'vue'
import type { DriveFile } from '../lib/drive'
import { AccessLost } from '../lib/driveErrors'
import { copyDraft } from '../lib/driveCopy'
import { DraftStorageFull, driveDraft, peekDraft, storeDraft, takeDraft, type DriveDraft } from '../lib/driveDraft'
import { leasedDrive, type EditLease } from '../lib/editLease'
import { EditingDenied, openDocument, RevisionChanged, saveEdits } from '../lib/driveDocuments'
import { createDocument, type ConfirmShared, type Created } from '../lib/driveCreate'
import { hasInput } from '../lib/seed'
import type { NewDocument } from '../lib/driveDraft'
import { explain, UserFacingError } from '../lib/userFacingError'
import { timings } from '../lib/timings'
import type { Breakdown } from '../lib/types'
import type { Workspace } from './drive'

type Snapshot = { file: DriveFile; breakdown: Breakdown }
type Target = Pick<Workspace, 'drive' | 'account' | 'signal' | 'documents' | 'breakdowns'>
/** A Breakdown that Drive has no file for yet. The first save with input creates it. */
export interface Creation { doc: NewDocument; confirmShared: ConfirmShared; created: (result: Created) => void }
type Session = { target: Target; signal: AbortSignal }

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
  const dirty = ref(false)
  const conflict = ref(false)
  const deciding = ref(false)
  // A poll may advance confirmed while the draft still derives from an older file.
  let baseHash: string | undefined
  let sentHash: string | undefined
  const saving = ref(false)
  /** The draft is being saved as a second document. */
  const keeping = ref(false)
  const durable = ref(false)
  const warning = ref('')
  const failure = ref('')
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
  let confirmed: Snapshot | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading: symbol | undefined
  let revision = 0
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
    saving.value = keeping.value = false
    failure.value = refreshError.value = ''
    if (!dirty.value) {
      conflict.value = false
      breakdown.value = undefined
      owner.value = warning.value = ''
      draft.value = undefined
    }
  }

  function persist(next?: Breakdown) {
    try {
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

  function schedule() {
    clearTimeout(timer)
    if (!owned.value || paused) return
    timer = setTimeout(autosave, timings.saveInDrive)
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
    if (!next || next !== before || content === previous || !session) return
    if (!owned.value) {
      // Something started while this tab was editing finished too late. View shows what is in Drive.
      if (!dirty.value && confirmed) breakdown.value = structuredClone(confirmed.breakdown)
      return
    }
    if (!editable.value) return
    next.updatedAt = Date.now()
    if (!dirty.value) {
      baseHash = file.value?.sha256Checksum
      sentHash = undefined
      // This draft is a new one. An unconfirmed second document belonged to the last.
      draft.value!.copy = undefined
    }
    revision++
    const creation = absent.value
    if (creation && !saving.value && !creation.doc.hashes.length && !hasInput(next, creation.doc.video)) {
      // Everything entered was removed again.
      clearTimeout(timer)
      dirty.value = false
      persist()
      return
    }
    dirty.value = true
    durable.value = persist(next)
    schedule()
  })

  function accept(snapshot: Snapshot) {
    confirmed = snapshot
    file.value = snapshot.file
    breakdown.value = structuredClone(snapshot.breakdown)
  }

  // An earlier upload may have landed without its response. Only that exact
  // payload can advance the base while the newer draft remains unsaved.
  function recognizeUpload(hash?: string) {
    if (!sentHash || hash !== sentHash) return false
    baseHash = sentHash
    sentHash = late = undefined
    failure.value = ''
    conflict.value = false
    // An unconfirmed second document belonged to the conflict that this upload ended.
    if (draft.value) draft.value.copy = undefined
    durable.value = persist(breakdown.value)
    return true
  }

  function start(target: Target, signal: AbortSignal, remote: Snapshot, lease?: EditLease, creation?: Creation) {
    const account = target.account.permissionId
    if (dirty.value && (owner.value !== account || confirmed?.file.id !== remote.file.id)) return
    session = reader = { target, signal }
    absent.value = creation
    declined = false
    owner.value = account
    if (lease) own(lease)
    reconcile(remote)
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

  /** Start editing with a lease, from what Drive and this browser hold now. Without `remote`, Drive couldn't be read. */
  function claim(lease: EditLease, remote?: Snapshot) {
    if (!reader || !confirmed) return
    invalidateRead()
    own(lease)
    // Another tab created it meanwhile.
    if (remote) absent.value = undefined
    const before = breakdown.value
    reconcile(remote ?? confirmed)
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
    owned.value = saving.value = keeping.value = deciding.value = retryRequested = false
    if (dirty.value && !durable.value) {
      durable.value = persist(breakdown.value)
      if (!durable.value) {
        warning.value = 'These edits are only in this tab, because the browser could not store them. Choose Edit here to save them.'
        return
      }
    }
    draft.value = undefined
    failure.value = ''
    // Without this, Edit would do nothing and not say why.
    if (!unreadable) warning.value = ''
    if (!dirty.value) return
    conflict.value = dirty.value = false
    const before = breakdown.value
    breakdown.value = session && confirmed && structuredClone(confirmed.breakdown)
    if (!session) owner.value = ''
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

  function reconcile(remote: Snapshot) {
    const account = owner.value
    // Before the stored draft is read, so that a version brought back is that draft.
    const newer = replacedByLateSave(remote)
    confirmed = remote
    if (newer) overwritten(newer)
    if (!dirty.value && owned.value) {
      if (unreadable) warning.value = ''
      unreadable = false
      try {
        draft.value = held ? takeDraft(account, remote.file.id, held.id, remote.file.sha256Checksum) : driveDraft(account, remote.file.id)
        if (draft.value.breakdown) {
          baseHash = draft.value.baseHash
          sentHash = late = draft.value.sentHash
          breakdown.value = draft.value.breakdown
          dirty.value = durable.value = true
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
      conflict.value = dirty.value = false
      accept(remote)
    } else {
      recognizeUpload(remote.file.sha256Checksum)
      conflict.value = !absent.value && (!baseHash || baseHash !== remote.file.sha256Checksum)
      if (editable.value && !conflict.value) schedule()
    }
  }

  function restrict(cause: unknown) {
    if (cause instanceof AccessLost) {
      if (file.value) session?.target.documents.forget(file.value.id)
      stop()
    } else if (cause instanceof EditingDenied && file.value) {
      file.value = { ...file.value, capabilities: { ...file.value.capabilities, canEdit: false } }
    }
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
  async function autosave() {
    if (!conflict.value && !declined) await write(baseHash)
  }

  async function write(expectedHash?: string) {
    const active = session
    const ref = file.value
    if (!active || active.signal.aborted || !ref || !editable.value || !owned.value || !dirty.value || saving.value || deciding.value) return
    clearTimeout(timer)
    reading = undefined
    let readBack = false
    let behind = false
    const sent = revision
    const snapshot: Breakdown = JSON.parse(JSON.stringify(breakdown.value))
    const creation = absent.value
    failure.value = ''
    if (creation && !creation.doc.hashes.length && !hasInput(snapshot, creation.doc.video)) {
      dirty.value = false
      persist()
      return
    }
    // Changed and changed back. Drive has exactly this, so there is nothing to send.
    if (!creation && confirmed && !sentHash && baseHash && expectedHash === baseHash && confirmed.file.sha256Checksum === baseHash
      && content(confirmed.breakdown) === content(snapshot)) {
      breakdown.value!.updatedAt = confirmed.breakdown.updatedAt
      conflict.value = dirty.value = false
      persist()
      return
    }
    saving.value = true
    try {
      if (!draft.value?.current()) {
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
        absent.value = draft.value.create = undefined
        creation.created(made)
        if (made.changed) {
          confirmed = { file: result, breakdown: landed }
          file.value = result
          baseHash = sentHash = undefined
          conflict.value = true
          durable.value = persist(breakdown.value)
          return
        }
      } else {
        result = await saveEdits(active.target.drive, ref, snapshot, active.signal, expectedHash, sending, confirmed?.breakdown.title)
        if (session !== active || active.signal.aborted) return
      }
      // An earlier try can have landed with less than there is now.
      behind = landed !== snapshot && JSON.stringify(landed) !== JSON.stringify(snapshot)
      active.target.documents.remember(result, landed)
      confirmed = { file: result, breakdown: landed }
      file.value = result
      refreshError.value = ''
      conflict.value = false
      baseHash = result.sha256Checksum
      sentHash = undefined
      // An unconfirmed second document belonged to the conflict that this save ended.
      draft.value.copy = undefined
      if (sent === revision && !behind) {
        dirty.value = false
        persist()
      } else {
        durable.value = persist(breakdown.value)
      }
    } catch (cause) {
      if (session !== active || active.signal.aborted) return
      if (cause instanceof RevisionChanged) {
        // The next save can reach preflight before the next poll.
        readBack = !!sentHash && cause.currentHash === sentHash
        conflict.value = !readBack
        return
      }
      // Without a file there is no access to lose.
      if (!absent.value) restrict(cause)
      failure.value = explain(cause) ?? 'Save unconfirmed. Check your connection. The app saves again with your next change.'
    } finally {
      if (session === active) {
        saving.value = false
        if (dirty.value && (sent !== revision || retryRequested || behind)) schedule()
        retryRequested = false
        if (readBack || conflict.value) await refresh()
      }
    }
  }

  /**
   * Save the draft as a second, private document and return to the one in Drive.
   * The draft stays until the new document is confirmed with everything typed.
   */
  async function keepBoth(cancel: AbortSignal) {
    const active = session
    const original = file.value
    const entry = draft.value
    if (!active || active.signal.aborted || !original || !entry || !conflict.value || !owned.value || !dirty.value || saving.value || deciding.value) return
    const stopped = () => session !== active || active.signal.aborted
    clearTimeout(timer)
    invalidateRead()
    saving.value = keeping.value = true
    failure.value = ''
    try {
      let result, sent
      do {
        sent = revision
        const snapshot: Breakdown = JSON.parse(JSON.stringify(breakdown.value))
        result = await copyDraft(active.target, original, snapshot, entry.copy, AbortSignal.any([active.signal, cancel]), copy => {
          if (stopped()) throw new Error('Save cancelled')
          if (!entry.current()) throw new UserFacingError('Draft changed in another tab. Check that tab before retrying.')
          const before = entry.copy
          entry.copy = copy
          durable.value = persist(breakdown.value)
          if (durable.value || !copy) return
          // Without a stored reservation, a reload would make a second document.
          entry.copy = before
          durable.value = persist(breakdown.value)
          throw new UserFacingError('Browser storage is full, so this could not start safely. Free some space, then choose Keep both again.')
        })
        if (stopped()) return
      } while (sent !== revision)
      active.target.documents.remember(result.file, result.breakdown)
      entry.copy = undefined
      conflict.value = dirty.value = false
      persist()
      const before = breakdown.value
      if (confirmed) {
        breakdown.value = structuredClone(confirmed.breakdown)
        if (before) onRemoteChange(before, confirmed.breakdown)
      }
      return result
    } catch (cause) {
      if (stopped()) return
      failure.value = (explain(cause) ?? (cancel.aborted ? 'Stopped.' : 'Your version is not confirmed in Drive.'))
        + ' Your draft is kept.' + (entry.copy && !explain(cause) ? ' Keep both again to finish the same copy.' : '')
    } finally {
      if (session === active) {
        saving.value = keeping.value = false
        void refresh()
      }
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
      if (dirty.value && !conflict.value && !failure.value && editable.value) schedule()
      return
    }
    if (action === 'overwrite') {
      await write(file.value?.sha256Checksum)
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
    conflict.value = dirty.value = false
    if (active && confirmed) {
      failure.value = ''
      const before = breakdown.value
      breakdown.value = structuredClone(confirmed.breakdown)
      if (before) onRemoteChange(before, confirmed.breakdown)
      await refresh()
    } else {
      breakdown.value = undefined
      owner.value = ''
    }
  }

  /** This tab's newer version, if `remote` is the previous tab's late upload on top of it. Reported once. */
  function replacedByLateSave(remote: Snapshot) {
    if (dirty.value || !late || !confirmed || remote.file.sha256Checksum !== late || confirmed.file.sha256Checksum === late) return
    late = undefined
    return confirmed
  }

  /**
   * The previous tab's upload landed after this tab's newer save and replaced it. Drive
   * has no conditional write to prevent that. Bring the newer version back as a draft.
   */
  function overwritten(newer: Snapshot) {
    if (!session) return
    try {
      storeDraft(owner.value, newer.file.id, newer.breakdown, newer.file.sha256Checksum)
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
      const remote = await openDocument(active.target.drive, ref, active.signal, confirmed)
      if (reading !== request || active.signal.aborted) return
      const regained = !editable.value && remote.file.capabilities?.canEdit
      file.value = remote.file
      refreshError.value = ''
      // A lost response can be confirmed by reading the exact revision back.
      if (dirty.value && JSON.stringify(remote.breakdown) === JSON.stringify(breakdown.value)) {
        clearTimeout(timer)
        conflict.value = dirty.value = false
        failure.value = ''
        persist()
      }
      if (dirty.value && recognizeUpload(remote.file.sha256Checksum)) {
        if (editable.value) schedule()
      } else if (dirty.value && baseHash && baseHash !== remote.file.sha256Checksum) conflict.value = true
      const newer = replacedByLateSave(remote)
      if (remote.breakdown !== confirmed?.breakdown) {
        active.target.documents.remember(remote.file, remote.breakdown)
        if (!dirty.value && JSON.stringify(remote.breakdown) !== JSON.stringify(breakdown.value)) {
          const before = breakdown.value
          accept(remote)
          if (before) onRemoteChange(before, remote.breakdown)
        }
      }
      confirmed = remote
      if (newer) overwritten(newer)
      if (regained && dirty.value) schedule()
    } catch (cause) {
      if (reading !== request || active.signal.aborted) return
      restrict(cause)
      refreshError.value = explain(cause) ?? 'Updates unavailable. Check your connection.'
    } finally {
      if (reading === request) invalidateRead()
    }
  }

  return { breakdown, file, editable, owner, dirty, durable, saving, failure, warning, refreshError,
    absent, pause, resume, owned, rescued, start, claim, relinquish, settle, stop, accept, snapshot: () => confirmed, save, refresh, reconnect, invalidateRead, conflict, deciding, resolveDraft, keepBoth, keeping, unavailable, unavailableDraft }
}
