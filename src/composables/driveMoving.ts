import { shallowRef, watch } from 'vue'
import { type DriveFile, folderType } from '../lib/drive/drive'
import { isDocument, itemName } from '../lib/drive/driveLibrary'
import { UserFacingError } from '../lib/userFacingError'
import { about } from '../lib/wording'
import type { useDriveFolder } from './driveFolder'
import type { useDriveRequests } from './driveRequests'
import { hiddenActions, staysDuringSave, type useDriveTileActions } from './driveTileActions'
import type { Workspace } from './driveWorkspace'
import { tell } from './messages'
import { moveInDrive } from './moving'
import { useTileDrag } from './tileDrag'

/** `seen`: the version that the tile showed when it was picked up. */
interface Held { item: DriveFile; from: DriveFile[]; seen?: string }

/** Moves an item of a Drive library to another folder: chosen from its menu, or dragged there or into the bin. */
export function useDriveMoving(target: Workspace, requests: ReturnType<typeof useDriveRequests>, folder: ReturnType<typeof useDriveFolder>, page: {
  signal: AbortSignal
  root: Parameters<typeof useTileDrag>[0]
  preview: Parameters<typeof useTileDrag>[1]
  actions: Pick<ReturnType<typeof useDriveTileActions>, 'shownVersion' | 'remove' | 'removeDocument'>
  /** Whether a tile can be picked up now. */
  draggable(): boolean
  /** A Local Breakdown is being saved to Drive, into any folder. */
  saving(): boolean
  /** Something is about to move. */
  starting(): void
  settled(): Promise<void>
}) {
  const { path, files, folders } = folder
  const { change, runNext, idle } = requests
  /** Chosen from the menu, on its way to the folder that the user opens next. */
  const moving = shallowRef<Omit<Held, 'seen'>>()

  function start(item: DriveFile) {
    page.starting()
    moving.value = { item, from: path.value }
  }
  function moveHere() {
    const { item, from } = moving.value!
    void change(item, async through => {
      if (await moveTo(through, item, from, path.value)) moving.value = undefined
    })
  }
  /** Returns whether it moved. The folder on screen stays, whatever the destination is. */
  async function moveTo(through: Workspace, item: DriveFile, from: DriveFile[], to: DriveFile[]) {
    const moved = await moveInDrive(through, item, from, to)
    if (!moved) return false
    if (moved.problem) tell(about(itemName(item), moved.problem), { tone: 'warning', signal: target.accountSignal })
    // A listing requested before the move was corrected by the Workspace, or will be when it arrives.
    if (!page.signal.aborted) folder.update()
    return true
  }

  /* ---------- dragging a tile, through folders if it is held over them ---------- */
  /** The folder that opens during the drag. It can still be loading. */
  let wanted: DriveFile[] | undefined
  /** Leave whatever opened during the drag, also if it is still loading. */
  function returnTo(from: DriveFile[]) {
    wanted = undefined
    folder.returnTo(from)
  }
  const { dragged, point, bin, overBin, cancel: cancelDrag } = useTileDrag<Held, DriveFile[]>(page.root, page.preview, {
    item(id) {
      if (moving.value || !page.draggable()) return
      const item = files.value.find(file => file.id === id)
      if (!item) return
      page.starting()
      return { name: itemName(item), item: { item, from: path.value, seen: page.actions.shownVersion(item) } }
    },
    place(key, { item }) {
      const index = path.value.findIndex(({ id }) => id === key)
      const next = index < 0 ? [...path.value, ...folders.value.filter(({ id }) => id === key)] : path.value.slice(0, index + 1)
      if (next.length === path.value.length || key === item.id || !next.at(-1)!.capabilities?.canAddChildren) return
      return { key, path: next }
    },
    async open(next) {
      wanted = next
      await idle()
      if (wanted !== next || page.signal.aborted) return
      await folder.navigate(next)
    },
    drop({ item, from }, into = path.value) {
      // Dropped somewhere else than in the folder that is still loading, so that one doesn't open any more.
      if (wanted && wanted.at(-1)!.id !== path.value.at(-1)!.id && wanted.at(-1)!.id !== into.at(-1)!.id) {
        folder.supersede()
        wanted = undefined
      }
      if (into.at(-1)!.id === from.at(-1)!.id) return
      void change(item, async through => {
        if (!await moveTo(through, item, from, into)) returnTo(from)
      }, runNext).then(page.settled)
    },
    deletable: ({ item }) => isDocument(item) ? !hiddenActions(item, true).includes('delete')
      : !!item.capabilities?.canTrash && !(item.mimeType === folderType && page.saving()),
    remove({ item, from, seen }) {
      // A folder that is still loading doesn't open any more.
      returnTo(from)
      void change(item, async through => {
        if (item.mimeType === folderType && page.saving()) throw new UserFacingError(staysDuringSave)
        await (isDocument(item) ? page.actions.removeDocument(through, item, seen) : page.actions.remove(through, item))
      }, runNext).then(page.settled)
    },
    cancel: ({ from }) => returnTo(from),
  })
  /** Another tab, or an answer that arrives during the drag, can take the item away. */
  watch(files, now => {
    const held = dragged.value?.item
    if (held && path.value.at(-1)!.id === held.from.at(-1)!.id && !now.some(({ id }) => id === held.item.id)) cancelDrag()
  }, { flush: 'sync' })

  return {
    moving, start, moveHere, dragged, point, bin, overBin,
    isDragged: (file: DriveFile) => dragged.value?.item.item.id === file.id,
    /** Nothing moves any more. Returns to the folder that the item is in, if that was visited. */
    stop() {
      cancelDrag()
      const from = moving.value?.from
      moving.value = undefined
      if (from) folder.returnTo(target.remembered(from) ? from : [target.breakdowns])
    },
  }
}
