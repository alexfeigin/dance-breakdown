import { useEventListener } from '@vueuse/core'
import { computed, ref, watch, type Ref } from 'vue'
import { clone } from '../lib/clone'
import type { DriveReference } from '../lib/breakdown/types'
import { openDocument } from '../lib/drive/driveDocuments'
import { newDocument } from '../lib/drive/driveCreate'
import { hasDraft } from '../lib/drive/driveDraft'
import { MissingFile } from '../lib/drive/driveErrors'
import { itemName } from '../lib/drive/driveLibrary'
import { untilAny } from '../lib/signals'
import { explain } from '../lib/userFacingError'
import { about } from '../lib/wording'
import type { useDriveEditing } from './driveEditing'
import { driveSession } from './driveSession'
import type { useDriveSync } from './driveSync'
import type { Workspace } from './driveWorkspace'
import { tell } from './messages'

/*
 * How a Drive Breakdown gets on screen and stays there: when a preview may be shown, which key is used, what is read,
 * whether a stored draft comes with it, whether an earlier format is upgraded, and whether a connection that is back goes
 * on or opens it again. It lasts as long as the edits (`driveEdits.ts`), so it also reconnects them after their page is
 * gone. Only a page opens.
 */

/** What the page's address says about the Breakdown. */
export interface OpeningContext {
  /** From the link. */
  resourceKey?: string
  /** The list it was opened from. */
  from?: string
  /** It was just begun here, and Drive may not have it. */
  isNew: boolean
}

/** What the page does while a Breakdown is opened on it. */
export interface OpeningPage {
  /** What began for this page ends with it. A save doesn't. */
  lifetime: AbortSignal
  /** Read each time, because the address changes while the page is there. */
  context: () => OpeningContext
  /** Work that nothing may interrupt. */
  busy: () => boolean
  /** What was on screen goes: its dialogs and its Video. */
  close: () => void
  /** Opening begins, in View mode. */
  begin: () => void
  /** Drive has no file for this one yet. */
  openNew: (target: Workspace, begun: NonNullable<ReturnType<typeof newDocument>>, signal: AbortSignal) => Promise<void>
  /** It is on screen, as Drive has it now. */
  opened: () => void
  /** The one on screen goes on over a new connection. */
  reconnected: () => void
  /** It was begun and left without input, so there is nothing to open. */
  nothing: () => void
}

export function useDriveOpening({ fileId, workspace, sync, editing, page, askLeftBehind }: {
  fileId: string
  workspace: Readonly<Ref<Workspace | undefined>>
  sync: ReturnType<typeof useDriveSync>
  editing: ReturnType<typeof useDriveEditing>
  /** The page that shows the Breakdown, while there is one. */
  page: () => OpeningPage | undefined
  askLeftBehind: () => Promise<unknown>
}) {
  const { lapsed } = driveSession
  const { file, breakdown, owner, dirty, deciding, leftBehind, unavailableDraft } = sync
  const opening = ref(false)
  /** How opening goes, or why the Breakdown isn't on screen. */
  const status = ref('')
  /** The lifetime of the account whose Breakdown this is, also while another one is connected. */
  let accountSignal: AbortSignal | undefined
  /** A reconnect or retry reads the Breakdown again, but the user opened it once. */
  const viewedBy = new Set<string>()
  /** Accounts that had this Breakdown in their library before Drive stopped finding it. */
  const lostBy = new Set<string>()

  /** The account that is connected in this tab, or was last. */
  const account = () => workspace.value?.account.permissionId ?? lapsed.value?.account
  /** The edits here are of that account. */
  const current = computed(() => account() === owner.value)
  /** Someone else's unsaved edits are here: another account is connected, or was last. */
  const wrongAccount = computed(() => dirty.value && !current.value)
  /** The Breakdown belongs to the account that this tab is waiting for. It stays, and can be edited. */
  const waiting = computed(() => !workspace.value && !!file.value && !!lapsed.value && current.value)

  /** Something didn't work. Without a Breakdown on screen, the page itself says it. */
  function fail(message: string) {
    if (file.value) tell(about(itemName(file.value), message), { tone: 'error', signal: accountSignal })
    else status.value = message
  }

  /** What the library knows about it. */
  const listed = (target: Workspace) =>
    target.known.get(fileId) ?? [...target.files, ...target.recent.value].find(item => item.id === fileId)

  /** Someone else's notes wait for Drive to confirm access, whether or not the shared list names them. */
  const mustConfirm = (target: Workspace, { resourceKey, from }: OpeningContext, picked?: DriveReference) =>
    !!picked || !!resourceKey || target.shared.value.some(item => item.id === fileId) || target.documents.borrowed(fileId)
    || from === 'recent' || from === 'shared'

  /** Open it from Drive. `picked`: the user just chose the file in Google Picker. */
  async function open(picked?: DriveReference) {
    const on = page()
    if (!on) return
    on.close()
    sync.stop()
    editing.cancel()
    if (!dirty.value) editing.release()
    const target = workspace.value
    opening.value = false
    if (!target || wrongAccount.value) return
    accountSignal = target.accountSignal
    const signal = untilAny(target.signal, on.lifetime)
    const begun = newDocument(target.account.permissionId, fileId)
    opening.value = true
    try {
      if (begun) {
        status.value = ''
        on.begin()
        await on.openNew(target, begun, signal)
      } else await openExisting(target, on, signal, picked)
    } catch (cause) {
      if (!signal.aborted) fail(explain(cause) ?? 'Could not open this Breakdown. Retry.')
    } finally {
      if (!signal.aborted) opening.value = false
    }
  }

  async function openExisting(target: Workspace, on: OpeningPage, signal: AbortSignal, picked?: DriveReference) {
    const context = on.context()
    const live = mustConfirm(target, context, picked)
    const preview = live || dirty.value ? undefined : target.documents.preview(fileId)
    if (preview) breakdown.value = clone(preview)
    status.value = preview ? 'Checking for updates…' : 'Opening Breakdown…'
    if (preview?.video?.kind === 'drive') status.value += ' Preparing Video…'
    file.value = undefined
    on.begin()
    const id = target.account.permissionId
    // Before the read, because a file that can't be opened leaves the library.
    const source = listed(target)
    try {
      let result = await target.documents.read({
        id: fileId, resourceKey: picked?.resourceKey ?? context.resourceKey ?? source?.resourceKey,
      }, live)
      signal.throwIfAborted()
      const before = editing.lease.value
      const lease = await editing.ifFree(target, signal, !!result.older && !!result.file.capabilities?.canEdit)
      // Another tab may have saved since the read.
      if (lease && lease !== before) result = await openDocument(target.drive, result.file, signal, result)
      // Whichever screen or link it is opened from. The lease can have gone during that read.
      result = await sync.upgrade(target, signal, result, editing.lease.value)
      signal.throwIfAborted()
      // Saves go on without the page, so they end with the connection only. The lease can have gone meanwhile.
      sync.start(target, target.signal, result, editing.lease.value)
      target.opened(result.file)
      lostBy.delete(id)
      if (!viewedBy.has(id)) {
        viewedBy.add(id)
        target.viewed(result.file)
      }
      status.value = ''
      on.opened()
      if (leftBehind.value) void askLeftBehind()
    } catch (cause) {
      if (signal.aborted) return
      const missing = cause instanceof MissingFile
      if (missing && on.context().isNew && !hasDraft(id, fileId)) return on.nothing()
      sync.unavailable(id, fileId)
      target.openFailed(fileId, cause)
      // Drive gives the same 404 for a link that was never approved, so say this only about a known Breakdown.
      if (missing && source) lostBy.add(id)
      fail(missing && lostBy.has(id) ? 'This Breakdown is no longer available to you.'
        : explain(cause) ?? 'Could not open this Breakdown. Check your connection and retry.')
    }
  }

  /** The connection is there, ended or is another one. The same Breakdown of the same account goes on, and any other is opened. */
  function follow(target: Workspace | undefined) {
    const on = page()
    const same = target ? current.value : waiting.value
    if (on && (!file.value || opening.value || !same)) return void open()
    if (!target || !current.value) return sync.detach()
    accountSignal = target.accountSignal
    sync.attach(target, target.signal)
    on?.reconnected()
  }
  watch(workspace, follow)

  /** The network is back. */
  function online() {
    if (!workspace.value) return
    const on = page()
    if (!on) {
      if (current.value) sync.reconnect()
      return
    }
    if (wrongAccount.value || opening.value || on.busy() || deciding.value) return
    if (file.value) sync.reconnect()
    else void open()
  }
  useEventListener(window, 'online', online)

  return {
    opening, status, current, wrongAccount, waiting, open, fail,
    get accountSignal() { return accountSignal },
    /** A page shows this now: go on with what an earlier one left, or open it. */
    arrive() {
      // An earlier page can have gone while it was opening.
      opening.value = false
      status.value = ''
      viewedBy.clear()
      lostBy.clear()
      follow(workspace.value)
    },
    /** Another tab took over editing. */
    stopped() {
      if (!file.value && workspace.value && !opening.value) void open()
    },
    /** The user has it open already, so opening it again doesn't count as another view. */
    viewed() { viewedBy.add(owner.value) },
    /** Take over the draft of a Breakdown that couldn't be opened, to discard it. Not if another tab is editing it. */
    async claimUnopened(target: Workspace) {
      if (!unavailableDraft.value || !editing.exclusive) return true
      const lease = await editing.ifFree(target, target.signal)
      if (lease) sync.unavailable(target.account.permissionId, fileId, lease)
      return !!lease
    },
    /** After one draft was discarded, another can still wait. */
    findUnopened(target: Workspace) {
      const id = target.account.permissionId
      if (!file.value && !dirty.value && hasDraft(id, fileId)) sync.unavailable(id, fileId)
    },
  }
}
