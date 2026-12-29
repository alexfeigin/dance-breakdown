import { computed, ref, shallowRef, watch } from 'vue'
import type { DriveFile } from '../lib/drive/drive'
import { AccessLost, NotConfirmedYet } from '../lib/drive/driveErrors'
import { standing } from '../lib/drive/draftStanding'
import { DraftStorageFull, driveDraft, type DriveDraft, hasDraft, type NewDocument, noteWritten, peekDraft, storeDraft, takeDraft, writtenHere } from '../lib/drive/driveDraft'
import { leasedDrive, type EditLease } from '../lib/drive/editLease'
import { type DriveDocument, EditingDenied, isTraceable, openDocument, type Pending, RevisionChanged, saveEdits, unusable, upgradeDocument } from '../lib/drive/driveDocuments'
import { createDocument, type ConfirmShared, type Created } from '../lib/drive/driveCreate'
import { isUnsaved, next as after, saved, type EditEvent, type EditState } from '../lib/breakdown/editState'
import { retryDelay } from '../lib/retry'
import { hasInput } from '../lib/breakdown/seed'
import { explain, UserFacingError } from '../lib/userFacingError'
import { timings } from '../lib/timings'
import type { Breakdown } from '../lib/breakdown/types'
import type { Workspace } from './driveWorkspace'
import { clone } from '../lib/clone'
import { untilAny } from '../lib/signals'

type Snapshot = DriveDocument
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
  /**
   * Checksums of uploads whose answer never came, oldest first. Each can have arrived, or land at any time, also on top of
   * a newer save. They stay until Drive shows them, or the user gives the edits up.
   */
  let sent: string[] = []
  const durable = ref(false)
  const warning = ref('')
  const refreshError = ref('')
  /** Counts versions that were put back into draft storage. */
  const rescued = ref(0)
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
  /** The version in Drive that competes with the one here. It is always there in a conflict, which only begins once it was read. */
  const theirs = computed(() => conflict.value ? confirmed.value?.breakdown : undefined)
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading: symbol | undefined
  let retryRequested = false
  /** Ends when the running upgrade does. It never rejects. */
  let upgrading: Promise<unknown> | undefined

  function stop() {
    unavailableDraft.value = false
    clearTimeout(timer)
    reading = undefined
    session = reader = undefined
    retryRequested = false
    deciding.value = false
    file.value = undefined
    refreshError.value = ''
    if (dirty.value) happened({ type: 'goOn' })
    else {
      sent = []
      happened({ type: 'settle' })
      breakdown.value = undefined
      owner.value = warning.value = ''
      draft.value = undefined
    }
  }

  function persist(next?: Breakdown) {
    try {
      noteWritten(owner.value, file.value?.id, !!next)
      if (!draft.value?.replace(next, baseHash, sent)) {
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
      if (!dirty.value && confirmed.value) breakdown.value = clone(confirmed.value.breakdown)
      return
    }
    if (!editable.value) return
    next.updatedAt = Date.now()
    if (!dirty.value) baseHash = file.value?.sha256Checksum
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
    breakdown.value = clone(snapshot.breakdown)
  }

  /** What the version in Drive means for the edits here. */
  const compared = (remote: Snapshot) => standing({ breakdown: breakdown.value!, base: baseHash, sent }, remote)
  /**
   * Follow from what Drive has now, which `confirmed` and `file` already say, to what becomes of unsaved edits. Returns
   * whether that changed anything, so that they can be saved, or needn't be.
   */
  function meet(remote: Snapshot) {
    const found = compared(remote)
    if (found === 'same') {
      clearTimeout(timer)
      arrived(remote)
      happened({ type: 'settle' })
      persist()
      return true
    }
    if (found === 'arrived') {
      // Only that exact upload, or the same content in another format, advances the base. The newer edits are still to be saved.
      baseHash = remote.file.sha256Checksum
      arrived(remote)
      happened({ type: 'goOn' })
      durable.value = persist(breakdown.value)
      return true
    }
    if (found === 'competes' && !absent.value) {
      clearTimeout(timer)
      happened({ type: 'compete' })
      return false
    }
    // The version that competed is gone again, so there is nothing to choose.
    if (found !== 'based' || !conflict.value) return false
    happened({ type: 'goOn' })
    return true
  }
  /** While Drive still has the earlier format, an upgrade that was sent can still arrive. */
  const arrived = ({ file, older, sameAs }: Snapshot) => {
    sent = sent.filter(hash => older ? hash !== file.sha256Checksum : !sameAs.includes(hash))
  }

  /**
   * What Drive has, after its document was brought to the current format if it was in an earlier one. Call it before
   * anything of it can be edited here, so nothing else is being sent. It is no edit: whatever goes wrong, the
   * Breakdown opens as it is, and nothing is tried again until it is opened again. Rejects only if it can't be opened any more.
   */
  function upgrade(target: Target, signal: AbortSignal, remote: Snapshot, lease?: EditLease): Promise<Snapshot> {
    if (!remote.older) return Promise.resolve(remote)
    const running = bringUpToDate(target, signal, remote, lease)
    const ended = running.catch(() => {}).finally(() => { if (upgrading === ended) upgrading = undefined })
    upgrading = ended
    return running
  }
  async function bringUpToDate(target: Target, signal: AbortSignal, remote: Snapshot, lease?: EditLease) {
    if (remote.older === 'moreContent') return remote
    const { file } = remote
    const ended = (now: Snapshot) => {
      target.documents.remember(now)
      return now
    }
    const pending = (older: Pending) => ended({ ...remote, older })
    if (!file.capabilities?.canEdit) return pending('readOnly')
    if (exclusive && !lease) return pending('otherTab')
    // Edits here know only the checksum they are based on. They must not look like edits of another version afterwards.
    if ((dirty.value || hasDraft(target.account.permissionId, file.id)) && !await isTraceable(remote)) return pending('draft')
    signal.throwIfAborted()
    try {
      const now = await upgradeDocument(lease ? leasedDrive(target.drive, lease) : target.drive, remote,
        untilAny(signal, lease?.signal, AbortSignal.timeout(10_000)), hash => { sent = [...sent.filter(other => other !== hash), hash] })
      arrived(now)
      return ended(now)
    } catch {
      signal.throwIfAborted()
      // Only the answer can be lost, or somebody else was faster. What Drive has now decides, and nothing is sent again.
      const now = await openDocument(target.drive, file, untilAny(signal, AbortSignal.timeout(10_000)), remote).catch(cause => {
        if (cause instanceof AccessLost || unusable(cause)) throw cause
        return remote
      })
      signal.throwIfAborted()
      if (!now.older) arrived(now)
      return ended(now.older && now.older !== 'moreContent' ? { ...now, older: 'failed' } : now)
    }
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
      signal: untilAny(signal, lease.signal),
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
    // They go with the draft.
    sent = []
    happened({ type: 'settle' })
    const before = breakdown.value
    breakdown.value = confirmed.value && file.value && clone(confirmed.value.breakdown)
    if (!breakdown.value) owner.value = ''
    if (before && breakdown.value) onRemoteChange(before, breakdown.value)
  }

  /** Finish the save that is running, or try one. Gives up after `limit`. */
  async function settle(limit: number) {
    paused = false
    clearTimeout(timer)
    let expired: ReturnType<typeof setTimeout> | undefined
    const finished = async () => {
      await upgrading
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
        draft.value = held ? takeDraft(account, remote.file.id, held.id, remote.sameAs) : driveDraft(account, remote.file.id)
        if (draft.value.breakdown) {
          baseHash = draft.value.baseHash
          // Such as an upgrade whose answer was lost.
          const others = sent
          sent = [...others, ...draft.value.sent]
          // Changed in Drive too, or not there at all: the user decides about more than whether to recover it.
          const competes = standing({ breakdown: draft.value.breakdown, base: baseHash, sent }, remote) === 'competes'
          if (arriving && !absent.value && !competes && !writtenHere(account, remote.file.id)
            && content(draft.value.breakdown) !== content(remote.breakdown)) {
            accept(remote)
            draft.value.create = undefined
            // The draft's own come back with it, if the user recovers it.
            sent = others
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
    if (dirty.value) meet(remote)
    else {
      arrived(remote)
      accept(remote)
    }
    if (dirty.value && editable.value && !conflict.value) schedule()
  }

  function takeUp(edits: Breakdown) {
    breakdown.value = edits
    happened({ type: 'edit' })
    durable.value = true
    // They are this tab's from now on, also for the next one it hands them to. If that can't be stored, that one asks.
    try { draft.value?.replace(edits, baseHash, sent) } catch { /* still stored as it was */ }
    noteWritten(owner.value, file.value?.id ?? confirmed.value?.file.id, true)
  }

  /** The user's answer about edits from an earlier visit. Until then nothing of them is sent, shown or removed. */
  function recover() {
    const before = breakdown.value
    const edits = draft.value?.breakdown
    if (!leftBehind.value || !edits || !confirmed.value) return
    happened({ type: 'settle' })
    baseHash = draft.value!.baseHash
    sent = [...sent, ...draft.value!.sent]
    takeUp(edits)
    // What Drive has can have changed while the question was open.
    meet(confirmed.value)
    if (dirty.value && editable.value && !conflict.value) schedule()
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
    else if (dirty.value && editable.value && !conflict.value) void autosave()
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
    const snapshot: Breakdown = clone(breakdown.value!)
    const creation = absent.value
    if (creation && !creation.doc.hashes.length && !hasInput(snapshot, creation.doc.video)) {
      happened({ type: 'settle' })
      persist()
      return
    }
    // Changed and changed back. Drive has exactly this, so there is nothing to send.
    const known = confirmed.value
    if (!creation && known && !sent.length && baseHash && expectedHash === baseHash && known.file.sha256Checksum === baseHash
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
        sent = [...sent.filter(other => other !== hash), hash]
        creation?.doc.hashes.push(hash)
        // The originating tab may close before Drive accepts the upload.
        durable.value = persist(breakdown.value)
      }
      let result: Snapshot
      if (creation) {
        const { target: { drive, account }, signal } = active
        const made = await createDocument({ drive, account, signal }, creation.doc, snapshot, creation.confirmShared, sending)
        if (session !== active || active.signal.aborted) return
        declined = !made
        if (!made) throw new UserFacingError('Not saved to Drive, because others can see the folder. Save changes asks again.')
        result = made
        absent.value = draft.value!.create = undefined
        creation.created(made)
        // An earlier version of the app had sent it. Somebody can edit it before the upgrade gets there.
        if (!made.changed) result = await upgrade(active.target, active.signal, made, held)
        if (session !== active || active.signal.aborted) return
        const changed = !result.sameAs.some(hash => made.sameAs.includes(hash))
        if (made.changed || changed) {
          confirmed.value = result
          file.value = result.file
          baseHash = undefined
          // The upgrade can still land.
          if (!changed) sent = []
          happened({ type: 'compete' })
          durable.value = persist(breakdown.value)
          return
        }
      } else {
        // Without the version that this replaces, nobody can tell whether the user has seen it.
        if (!expectedHash) throw new NotConfirmedYet(ref.name)
        result = await saveEdits(active.target.drive, ref, snapshot, active.signal, expectedHash, sending, known?.breakdown.title)
        if (session !== active || active.signal.aborted) return
      }
      // An earlier try can have landed with less than there is now.
      const behind = result.breakdown !== snapshot && JSON.stringify(result.breakdown) !== JSON.stringify(snapshot)
      active.target.documents.remember(result)
      confirmed.value = result
      file.value = result.file
      refreshError.value = ''
      baseHash = result.file.sha256Checksum
      arrived(result)
      happened({ type: 'stored', behind })
      if (dirty.value) {
        durable.value = persist(breakdown.value)
        schedule()
      } else persist()
    } catch (failed) {
      if (session !== active || active.signal.aborted) return
      let cause = failed
      if (cause instanceof RevisionChanged) {
        // The save can hear of it before the next look at Drive does. What is there decides what follows.
        try {
          const remote = await openDocument(active.target.drive, ref, active.signal, confirmed.value)
          if (session !== active || active.signal.aborted) return
          happened({ type: 'goOn' })
          follow(active, remote)
          if (dirty.value && !conflict.value) schedule()
          return
        } catch (unread) {
          if (session !== active || active.signal.aborted) return
          cause = unread
        }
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

  /** Whether edits from here can be in Drive without the app knowing. After a failed open, only the stored draft says. */
  const unanswered = () => !!(unavailableDraft.value ? draft.value?.sent : sent)?.length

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
    if (accepted && action === 'discard' && conflict.value && !await stillChosen(active)) return
    deciding.value = false
    if (!accepted) {
      if (dirty.value && !conflict.value && editable.value) schedule()
      return
    }
    if (action === 'overwrite') {
      // Based on what the user saw from now on. If Drive doesn't answer, it is tried again without another question, and
      // anything newer in Drive is asked about again.
      const seen = confirmed.value?.file.sha256Checksum
      if (!seen) return
      baseHash = seen
      durable.value = persist(breakdown.value)
      await write(seen)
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
    // Given up, so an upload that arrives after all is just what Drive has.
    sent = []
    happened({ type: 'settle' })
    if (confirmed.value && file.value) {
      const before = breakdown.value
      breakdown.value = clone(confirmed.value.breakdown)
      if (before) onRemoteChange(before, confirmed.value.breakdown)
      await refresh()
    } else {
      breakdown.value = undefined
      owner.value = ''
    }
  }

  /**
   * The edits here are about to go for the version in Drive that the user was shown. Whether Drive still has that one.
   * Otherwise they stay, and what it has now decides what follows.
   */
  async function stillChosen(active?: Session) {
    const shown = confirmed.value
    const kept = 'Could not check which version Google Drive has now, so nothing was discarded. '
    if (!active || !file.value || !shown) {
      deciding.value = false
      warning.value = kept + 'Reconnect, then choose again.'
      return false
    }
    try {
      const remote = await openDocument(active.target.drive, file.value, active.signal, shown)
      if (!deciding.value || session !== active || active.signal.aborted) return false
      warning.value = ''
      if (remote.sameAs.includes(shown.file.sha256Checksum!)) return true
      deciding.value = false
      follow(active, remote)
      if (dirty.value && !conflict.value && editable.value) schedule()
    } catch (cause) {
      if (session !== active || active.signal.aborted) return false
      deciding.value = false
      if (!restrict(cause)) warning.value = kept + (explain(cause) ?? 'Check your connection, then choose again.')
    }
    return false
  }

  /**
   * The version that Drive had, if `remote` is an earlier upload that landed late, on top of it. It is this tab's newer
   * one, or the one that competes with the edits here. Those edits contain everything else that Drive can have had.
   */
  function replacedByLateSave({ file: { sha256Checksum: hash } }: Snapshot) {
    const known = confirmed.value
    // An upgrade has the same content, so it replaced nothing.
    if (!known || !hash || !sent.includes(hash) || known.sameAs.includes(hash)) return
    if (dirty.value && !conflict.value) return
    return { ...known, whose: conflict.value ? 'the other version before you chose. That one' : 'your newer version. Yours' }
  }

  /**
   * An earlier upload, from here or from the tab before, landed after a newer save and replaced it. Drive
   * has no conditional write to prevent that. Bring that version back as a draft, which the user is asked about next.
   */
  function overwritten({ whose, ...newer }: Snapshot & { whose: string }) {
    if (!session) return
    try {
      storeDraft(owner.value, newer.file.id, newer.breakdown, newer.file.sha256Checksum)
      noteWritten(owner.value, newer.file.id, true)
      rescued.value++
      warning.value = 'An earlier save arrived late and replaced ' + whose + ' is kept as a draft.'
    } catch {
      warning.value = 'An earlier save arrived late and replaced ' + whose + ' is gone from Drive, and the browser could not keep a copy.'
    }
  }

  function invalidateRead() {
    reading = undefined
  }

  /** Show what Drive has now, or find out what it means for unsaved edits. */
  function follow(active: Session, remote: Snapshot) {
    const regained = !editable.value && remote.file.capabilities?.canEdit
    const changed = remote.breakdown !== confirmed.value?.breakdown
    const newer = replacedByLateSave(remote)
    const unsaved = dirty.value
    file.value = remote.file
    confirmed.value = remote
    refreshError.value = ''
    if (changed) active.target.documents.remember(remote)
    if (unsaved) {
      if (meet(remote) && dirty.value && editable.value) schedule()
    } else {
      arrived(remote)
      if (changed && JSON.stringify(remote.breakdown) !== JSON.stringify(breakdown.value)) {
        const before = breakdown.value
        accept(remote)
        if (before) onRemoteChange(before, remote.breakdown)
      }
    }
    if (newer) overwritten(newer)
    if (regained && dirty.value && !conflict.value) {
      happened({ type: 'goOn' })
      schedule()
    }
  }

  async function refresh() {
    const active = session
    const ref = file.value
    if (!active || active.signal.aborted || !ref || absent.value || reading || saving.value || deciding.value) return
    const request = reading = Symbol()
    try {
      const remote = await openDocument(active.target.drive, ref, active.signal, confirmed.value)
      if (reading !== request || active.signal.aborted) return
      // A draft that couldn't be read when editing began. It has to be known before anything is typed.
      if (unreadable && owned.value && !dirty.value) return reconcile(remote, true)
      follow(active, remote)
    } catch (cause) {
      if (reading !== request || active.signal.aborted) return
      restrict(cause)
      refreshError.value = explain(cause) ?? 'Updates unavailable. Check your connection.'
    } finally {
      if (reading === request) invalidateRead()
    }
  }

  return { breakdown, file, editable, owner, state, dirty, durable, saving, failure, retrying, warning, refreshError, theirs, leftBehind,
    absent, pause, resume, owned, rescued, upgrade, start, attach, detach, claim, relinquish, settle, stop, accept, snapshot: () => confirmed.value, save, refresh, reconnect,
    invalidateRead, conflict, unanswered, deciding, resolveDraft, recover, abandon, unavailable, unavailableDraft }
}
