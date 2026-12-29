import { nextTick, ref, shallowRef, watch, type Ref } from 'vue'
import { openDocument } from '../lib/drive/driveDocuments'
import { hasDraft, noteWritten, writerIsOpen } from '../lib/drive/driveDraft'
import { MissingFile, AccessLost } from '../lib/drive/driveErrors'
import { during } from './messages'
import { leaseName, LeaseRefused, leasesSupported, requestLease, tryLease, type EditLease } from '../lib/drive/editLease'
import type { Workspace } from './driveWorkspace'
import type { useDriveSync } from './driveSync'
import { newestOnly, untilAny } from '../lib/signals'

type Sync = ReturnType<typeof useDriveSync>
interface Page {
  fileId: string
  workspace: Ref<Workspace | undefined>
  /** Resolves once no sign-in is going on. */
  connected: () => Promise<unknown>
  /** Ask the user whether to recover or abandon edits from an earlier visit. */
  askLeftBehind: () => Promise<unknown>
  /** A change that can't be interrupted or repeated elsewhere, such as choosing a new Video. */
  busy: () => boolean
  /** Nothing here needs the lease any more. */
  idle: () => boolean
  /** Editing stopped here. Leave Edit and Cut. */
  stopped: () => void
}

/**
 * Which tab may edit this Drive Breakdown. Plain viewing takes no lease, with two exceptions: opening the Breakdown takes
 * a free one if there is a stored draft, to save it or to ask about it, and if the document has to be upgraded.
 */
export function useDriveEditing(sync: Sync, page: Page) {
  const exclusive = leasesSupported()
  const lease = shallowRef<EditLease>()
  const moved = ref(false)
  const waiting = ref(false)
  /** Input stops while another tab waits for this one's last edits. */
  const frozen = ref(false)
  const notice = ref('')
  /** The lease was just taken, and what it is for hasn't started yet. */
  const starting = ref(false)
  const attempt = newestOnly()
  let handled = false

  const nameFor = (target: Workspace) => leaseName(target.account.permissionId, page.fileId)

  async function asked() {
    if (page.busy()) return 'busy' as const
    frozen.value = true
    try {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
      await nextTick()
      await sync.settle(5000)
      if (page.busy()) return 'busy' as const
      if (sync.dirty.value && !sync.durable.value) {
        notice.value = 'Another tab wants to edit this Breakdown. Your edits are only in this tab, so save or discard them first.'
        return 'unsaved' as const
      }
    } finally {
      frozen.value = false
    }
    // The lease ends right after this, and `lost` returns the tab to View.
  }

  function hold(next: EditLease) {
    lease.value = next
    handled = false
    moved.value = false
    notice.value = ''
    next.signal.addEventListener('abort', () => lost(next))
  }

  function lost(old: EditLease) {
    if (lease.value !== old) return
    lease.value = undefined
    frozen.value = false
    const mine = sync.dirty.value
    sync.relinquish()
    // The draft is the other tab's now.
    if (mine && !sync.dirty.value) noteWritten(sync.owner.value, page.fileId, false)
    notice.value = ''
    moved.value = true
    page.stopped()
  }

  function release() {
    const old = lease.value
    lease.value = undefined
    sync.relinquish()
    old?.release()
  }

  /** Run `use` once this tab may edit and shows the current content. Otherwise say why not. */
  async function claim<T>(use: () => T) {
    // At once if there is no question, because without a use the lease goes.
    if (!exclusive || lease.value) return !sync.leftBehind.value || await answered() ? use() : undefined
    if (waiting.value || starting.value) return
    waiting.value = starting.value = true
    try {
      // It can take a while for another tab to save and hand over.
      const started = await during('Starting to edit…', obtain, { actions: [{ label: 'Cancel', run: attempt.end }], signal: page.workspace.value?.accountSignal })
      if (started && await answered()) return use()
    } finally {
      // `use` has begun, so the page knows by itself that it needs the lease.
      waiting.value = starting.value = false
    }
  }

  /** Nothing is edited while it is open whether earlier edits are recovered. Closing the question changes nothing. */
  async function answered() {
    if (sync.leftBehind.value) await page.askLeftBehind()
    return !sync.leftBehind.value
  }

  async function obtain(): Promise<boolean> {
    await page.connected()
    const target = page.workspace.value
    const file = sync.file.value
    if (!target || !file) return false
    const signal = attempt.begin(target.signal)
    notice.value = ''
    let got: EditLease | undefined
    try {
      const free = await tryLease(nameFor(target), asked)
      got = free ?? await requestLease(nameFor(target), asked, signal)
      // The tab before this one may have just saved. Offline, go on from what is on screen:
      // every save checks the revision in Drive first.
      const limit = untilAny(signal, got.signal, AbortSignal.timeout(10_000))
      const found = await openDocument(target.drive, file, limit, sync.snapshot()).catch(cause => {
        if (cause instanceof AccessLost && !(sync.absent.value && cause instanceof MissingFile)) throw cause
        return undefined
      })
      // Opening it left that to the tab that was editing, or it didn't work then.
      const remote = found && await sync.upgrade(target, untilAny(signal, got.signal), found, got)
      // The tab that had the lease may only have been asking about edits that an earlier visit left behind.
      const handedOver = !free && await writerIsOpen(target.account.permissionId, page.fileId, (remote ?? sync.snapshot())?.sameAs)
      signal.throwIfAborted()
      got.signal.throwIfAborted()
      hold(got)
      sync.claim(got, remote, !handedOver)
      return sync.editable.value
    } catch (cause) {
      got?.release()
      if (signal.aborted) return false
      if (cause instanceof AccessLost) void sync.refresh()
      else notice.value = cause instanceof LeaseRefused ? cause.message : 'Could not start editing. Try again.'
      return false
    }
  }

  /** The lease for a Breakdown that has no file yet. Throws `LeaseRefused` if another tab keeps it. */
  async function forNew(target: Workspace, signal: AbortSignal) {
    if (!exclusive || lease.value) return lease.value
    const got = await requestLease(nameFor(target), asked, signal)
    hold(got)
    return got
  }

  /** The lease, if no other tab is editing and a stored draft waits for a tab, or an earlier format for its upgrade. */
  async function ifFree(target: Workspace, signal: AbortSignal, older = false) {
    if (!exclusive || lease.value || !(older || hasDraft(target.account.permissionId, page.fileId))) return lease.value
    const got = await tryLease(nameFor(target), asked)
    if (signal.aborted) got?.release()
    signal.throwIfAborted()
    if (got) hold(got)
    return got
  }

  /** With nothing unsaved here, whether another draft still waits. If so, bring it up and say so. */
  function draftWaits() {
    if (sync.dirty.value || !hasDraft(sync.owner.value, page.fileId)) return false
    if (lease.value) sync.claim(lease.value)
    notice.value = 'This Breakdown has other unsaved edits in this browser. Save or discard them before deleting it.'
    return true
  }

  /** Pick up a draft that a tab left behind after this one was opened. */
  async function recover() {
    const target = page.workspace.value
    if (!target || sync.dirty.value || !sync.file.value || starting.value) return
    starting.value = true
    try {
      const got = await ifFree(target, target.signal)
      if (got && !sync.dirty.value) sync.claim(got)
    } catch { /* disconnected */ } finally {
      starting.value = false
    }
  }

  if (exclusive) {
    watch(sync.dirty, dirty => {
      if (dirty) handled = true
      else notice.value = ''
    }, { flush: 'sync' })
    watch(() => !!lease.value && !starting.value && page.idle(), idle => {
      if (!idle) return
      // After one draft is settled, another may still be there. Go on with that one first.
      const again = handled && hasDraft(sync.owner.value, page.fileId)
      handled = false
      if (again) sync.claim(lease.value!)
      if (!sync.dirty.value) release()
    })
    watch(sync.rescued, recover)
  }
  return { exclusive, lease, moved, waiting, frozen, notice, claim, draftWaits, forNew, ifFree, release, cancel: attempt.end }
}
