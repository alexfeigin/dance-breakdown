import { computed, ref, shallowRef } from 'vue'
import { children, type DriveFile, folderType } from '../lib/drive/drive'
import { checkPath } from '../lib/drive/driveLibrary'
import { explain } from '../lib/userFacingError'
import type { useDriveRequests } from './driveRequests'
import type { Workspace } from './driveWorkspace'
import { tell } from './messages'

/** The folder of Drive that is open in a library, and the way to others. */
export function useDriveFolder(target: Workspace, { busy, run }: ReturnType<typeof useDriveRequests>, page: {
  start: DriveFile[]
  signal: AbortSignal
  /** The connection ended. Folders are shown as last seen, and nothing asks Drive. */
  lapsed?(): boolean
  /** Only to choose something, so the library itself stays in its folder. */
  aside?: boolean
  /** A folder is about to be read. */
  opening?(): void
}) {
  const lapsed = () => !!page.lapsed?.()
  const path = shallowRef(page.start)
  const files = shallowRef<DriveFile[]>([])
  const folder = computed(() => path.value.at(-1)!)
  const folders = computed(() => files.value.filter(file => file.mimeType === folderType))
  const refreshing = ref(false)
  /** Whether the open folder has been shown, now or when it was last visited. */
  let listed = false
  /** Why the open folder can't be shown. */
  const unread = ref('')
  /** What the user was told about a listing. A later one that works takes it back. */
  let outdated: ReturnType<typeof tell> | undefined
  /** Only the newest listing request may change the screen. */
  let latest = 0

  async function browse(next: DriveFile[]) {
    page.opening?.()
    const request = ++latest
    try {
      await load(next, request)
    } catch (cause) {
      // The user is somewhere else by now, so this failure is not news.
      if (request !== latest || page.signal.aborted) return
      const reason = explain(cause) ?? 'Check your connection.'
      if (!listed) unread.value = reason
      else if (next.at(-1)!.id !== folder.value.id) {
        tell('“' + next.at(-1)!.name + '” didn’t open. ' + reason, { tone: 'error', signal: target.accountSignal })
      } else {
        outdated = tell('“' + folder.value.name + '” in Google Drive was not refreshed, so what you see may be out of date. ' + reason,
          { tone: 'warning', signal: target.accountSignal })
      }
    }
  }
  /** The open folder is on screen, as `items`. */
  function show(next: DriveFile[], items: DriveFile[]) {
    path.value = next
    files.value = items
    listed = true
    unread.value = ''
  }
  async function load(next: DriveFile[], request: number) {
    const settle = target.asking()
    await target.returning(next)
    page.signal.throwIfAborted()
    const checked = await checkPath(target.drive, next, page.signal)
    const items = settle(checked.at(-1)!, await children(target.drive, checked.at(-1)!.id, page.signal))
    page.signal.throwIfAborted()
    // A folder that was left still gets its fresh listing remembered for next time.
    if (request !== latest) return target.listed(checked, items)
    outdated?.withdraw()
    show(checked, items)
    if (page.aside) target.listed(checked, items)
    else target.browsed(checked, items)
  }

  /**
   * A visited folder shows its remembered listing at once and refreshes in the
   * background. Writes re-check Drive themselves, so nothing acts on the
   * remembered copy. A folder never visited loads before it shows.
   */
  function navigate(next: DriveFile[]) {
    const remembered = target.remembered(next)
    if (lapsed()) return showRemembered(remembered ? next : [target.breakdowns])
    if (!remembered || busy.value || target.returning(next)) return run(() => browse(next))
    show(next, remembered)
    if (!page.aside) target.browsed(next, remembered, false)
    refreshing.value = true
    const request = browse(next)
    const current = latest
    void request.finally(() => {
      if (current === latest) refreshing.value = false
    })
  }
  function showRemembered(next: DriveFile[]) {
    show(next, target.remembered(next) ?? [])
    // A reconnect returns to this folder.
    target.browsed(next, files.value, false)
  }

  /** Without a connection only visited folders can be shown. */
  const visited = (next: DriveFile[]) => !lapsed() || !!target.remembered(next)
  const trail = computed(() => path.value.map((part, i) => ({ name: part.name, place: part.id, disabled: busy.value || !visited(path.value.slice(0, i + 1)) })))
  /** No listing that is still on its way changes the screen. */
  function supersede() {
    latest++
    refreshing.value = false
  }
  return {
    path, files, folder, folders, refreshing, unread, trail, visited, show, navigate, supersede,
    /** Reads Drive before showing anything. Call it inside a request. */
    read: () => browse(path.value),
    /** Show what the workspace knows of the open folder by now. */
    update() { files.value = target.remembered(path.value) ?? files.value },
    /** Leave whatever is on screen or still loading for this folder, as last seen. */
    returnTo(next: DriveFile[]) {
      supersede()
      showRemembered(next)
    },
    /** A listing requested before the deletion must not bring the item back. */
    removed(id: string) {
      supersede()
      files.value = files.value.filter(item => item.id !== id)
    },
  }
}
