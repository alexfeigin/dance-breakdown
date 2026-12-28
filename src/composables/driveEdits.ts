import { computed, effectScope, onScopeDispose, ref, shallowReactive, watch, type Ref } from 'vue'
import { finishDocument, type Created } from '../lib/drive/driveCreate'
import { leaseName, leasesSupported } from '../lib/drive/editLease'
import type { Breakdown } from '../lib/breakdown/types'
import { about, breakdownTitle } from '../lib/wording'
import { askChoice } from './confirmation'
import { tellExposed } from './createInDrive'
import { driveSession, type Workspace } from './drive'
import { useDriveEditing } from './driveEditing'
import { useDriveSync } from './driveSync'
import { tell, tellWhile } from './messages'
import { itemName } from '../lib/drive/driveLibrary'

/*
 * The Drive Breakdowns that this tab is editing. Edits belong to the app and not to a page: `DriveView` shows them, and
 * when it is left, whatever isn't in Drive yet is still saved from here. They end when nothing is unsaved, or when only
 * the user can settle it. The draft then waits in this browser.
 */

/** What the page that shows a Breakdown adds. */
interface Page {
  /** Another version came on screen. */
  changed: (before: Breakdown, after: Breakdown) => void
  /** A change that can't be interrupted or repeated elsewhere, such as choosing a new Video. It can outlast the page. */
  busy: () => boolean
  /** Nothing on the page needs to go on editing. */
  idle: () => boolean
  /** Editing stopped here. Leave Edit and Cut. */
  stopped: () => void
  created: (made: Created) => void
}

export type DriveEdits = ReturnType<typeof edits>
/** By file. */
const open = shallowReactive(new Map<string, DriveEdits>())

function edits(fileId: string, workspace: Ref<Workspace | undefined>) {
  const { lapsed } = driveSession
  const scope = effectScope(true)
  let page: Page | undefined
  const onPage = ref(false)
  return scope.run(() => {
    const sync = useDriveSync((before, after) => { if (onPage.value) page!.changed(before, after) }, leasesSupported())
    const { file, breakdown, owner, editable, dirty, saving, durable, conflict, failure, retrying, refreshError, warning, leftBehind } = sync
    /** The lifetime of the account whose Breakdown this is, also while another one is connected. */
    let accountSignal: AbortSignal | undefined
    /** The question that is open. */
    let asking: Promise<void> | undefined

    /** Closing the question is no answer: the draft stays, and nothing of it is sent. */
    const askLeftBehind = () => asking ??= askChoice({
      title: 'Unsaved work', message: 'You have some unsaved work on this device. Would you like to recover it or abandon it?',
      action: 'Recover', alternative: 'Abandon', cancelLabel: 'Not now',
    }, workspace.value?.signal).then(answer => {
      if (answer) (answer.alternative ? sync.abandon : sync.recover)()
    }).finally(() => { asking = undefined })

    const editing = useDriveEditing(sync, {
      fileId, workspace, askLeftBehind, connected: driveSession.settled,
      busy: () => !!page?.busy(),
      idle: () => !dirty.value && !saving.value && !asking && !page?.busy() && (!onPage.value || page!.idle()),
      stopped() {
        // Its draft says that it is new, until the other tab creates it.
        if (sync.absent.value) finishDocument(owner.value, fileId)
        if (onPage.value) page!.stopped()
      },
    })

    /** What messages call this Breakdown. */
    const name = () => file.value ? itemName(file.value) : breakdownTitle(breakdown.value?.title)
    /** What went wrong without a Breakdown on screen is on the page itself. */
    const told = () => ({ signal: accountSignal, about: file.value && accountSignal && name() })
    const lastingly = (kind: string) => ({ key: fileId + ' ' + kind })
    const where = () => durable.value ? 'only on this device.' : 'only in this tab, so keep it open.'
    const problem = tellWhile(() => file.value && failure.value && dirty.value
      ? failure.value + (retrying.value ? ' The app keeps trying. Until it works, your changes are ' : ' Your changes are ') + where() : '',
    () => ({ tone: 'error', ...told() }), lastingly('save'))
    // The same outage is told once, by the save.
    tellWhile(() => file.value && !failure.value ? refreshError.value : '', () => ({ tone: 'warning', ...told() }), lastingly('refresh'))
    tellWhile(() => warning.value, () => ({ tone: 'warning', ...told() }), lastingly('draft'))
    tellWhile(() => editing.notice.value, () => ({ tone: 'warning', ...told() }), lastingly('notice'))
    tellWhile(() => editing.moved.value && file.value ? 'Editing moved to another tab.' : '', () => ({ tone: 'info', ...told() }), lastingly('moved'))

    watch(file, (now, before) => {
      if (now && before && now.id === before.id && now.name !== before.name) workspace.value?.renamed(now)
    }, { flush: 'sync' })

    /** Whether the account whose edits these are is, or was last, connected in this tab. */
    const current = computed(() => (workspace.value?.account.permissionId ?? lapsed.value?.account) === owner.value)
    const here = () => open.get(fileId) === self

    /** Without a page: go on for as long as that can lead somewhere. */
    function settle() {
      if (onPage.value || page?.busy()) return
      const waits = dirty.value && (!durable.value || (current.value && !conflict.value && sync.state.value.at !== 'refused' && editable.value && !!file.value))
      if (waits) return
      if (dirty.value && current.value) {
        const path = '#/drive/' + fileId
        tell(about(name(), conflict.value ? 'It was also changed in Drive. Open it to choose the version to keep.'
          : (failure.value || 'You can’t change it in Google Drive any more.') + ' Your changes are kept on this device. Open it to try again.'),
          { tone: 'warning', signal: accountSignal, actions: [{ label: 'Open', run: () => { location.hash = path } }] })
      }
      end()
    }
    function end() {
      if (here()) open.delete(fileId)
      editing.cancel()
      sync.stop()
      editing.release()
      scope.stop()
    }
    watch([sync.state, current, durable, editable], settle, { flush: 'post' })
    watch(workspace, target => {
      if (onPage.value) return
      if (!target || !current.value) sync.detach()
      else connect(target)
    })
    const online = () => { if (!onPage.value && workspace.value && current.value) sync.reconnect() }
    const warn = (event: BeforeUnloadEvent) => { if (dirty.value && !durable.value) event.preventDefault() }
    window.addEventListener('online', online)
    window.addEventListener('beforeunload', warn)
    onScopeDispose(() => {
      window.removeEventListener('online', online)
      window.removeEventListener('beforeunload', warn)
    })

    /** Go on with the Breakdown that is here, over a new connection of the same account. */
    function connect(target: Workspace) {
      accountSignal = target.accountSignal
      sync.attach(target, target.signal)
    }

    const self = {
      sync, editing, askLeftBehind, connect, leftBehind,
      /** The user asked for a save, so the same problem is news again. */
      problemAgain: problem.again,
      /** The page belongs to this account from now on. */
      belongsTo(target: Workspace) { accountSignal = target.accountSignal },
      /** Drive has the file of a new Breakdown now. */
      created(made: Created) {
        const target = workspace.value!
        finishDocument(target.account.permissionId, made.file.id)
        if (made.path.length) target.added(made.file, made.path)
        target.opened(made.file)
        target.viewed(made.file)
        if (made.exposed) tellExposed(target, made.file)
        if (onPage.value) page!.created(made)
      },
      show(next: Page) {
        page = next
        onPage.value = true
      },
      /** The page is gone. What it was still doing keeps the lease until `settle`. */
      leave() {
        onPage.value = false
        // The title is often the last thing typed.
        sync.resume()
        settle()
      },
      settle,
      end,
      busy: () => !!page?.busy(),
    }
    return self
  })!
}

/** For a page that opens this Breakdown. It takes back what an earlier page left to be saved. */
export function driveEdits(fileId: string) {
  const kept = open.get(fileId)
  if (kept && !kept.busy()) return kept
  const fresh = edits(fileId, driveSession.workspace)
  open.set(fileId, fresh)
  return fresh
}

/** Stop saving this one from here, because the user gives it up. Resolves once its lease is free. */
export async function stopEdits(account: string, fileId: string) {
  const kept = open.get(fileId)
  const leased = !!kept?.editing.lease.value
  kept?.end()
  if (leased) await navigator.locks.request(leaseName(account, fileId), () => {})
}

/** Whether edits of the account that was connected last wait for Drive. */
export const waitForDrive = () => [...open.values()].some(({ sync }) => sync.dirty.value)
/** Changes whenever the drafts of this tab can have changed in a way that a list of them shows. */
export const editsAt = () => [...open].map(([id, { sync }]) => id + ' ' + sync.state.value.at).join()
