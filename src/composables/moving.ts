import type { DriveFile } from '../lib/drive'
import { moveItem, undoMove, type Moved } from '../lib/driveLibrary'
import { samePath, type FolderPath } from '../lib/folders'
import type { Breakdown } from '../lib/types'
import { UserFacingError } from '../lib/userFacingError'
import { ask, tell } from './confirmation'
import { itemName } from './deleting'
import type { Workspace } from './drive'
import { flash } from './flash'
import { existingFolder, moveBreakdown, moveFolder, state } from './store'
import { offerUndo } from './undo'
import { breakdownTitle } from '../lib/wording'

/*
 * The one move of the app, for the menu and for a dropped tile, on this browser and in Drive.
 * Each offers to undo it.
 */

const quoted = (name: string) => '“' + name + '”'
const movedBack = (name: string) => flash(quoted(name) + ' moved back.', 4000)

/** Move a Breakdown, or a folder with everything in it, on this browser. Throws if it can't go there. */
export function moveLocal(item: Breakdown | FolderPath, to: FolderPath) {
  const folder = 'length' in item
  const name = folder ? item.at(-1)! : breakdownTitle(item.title)
  const from = folder ? item.slice(0, -1) : item.folder ?? []
  let undo: () => void
  if (folder) {
    const moved = moveFolder(item, to)
    undo = () => {
      if (!samePath(existingFolder(moved), moved)) throw gone()
      moveFolder(moved, from)
    }
  } else {
    moveBreakdown(item, to)
    undo = () => {
      const current = state.breakdowns.find(({ id }) => id === item.id)
      if (!current || !samePath(current.folder ?? [], to)) throw gone()
      moveBreakdown(current, from)
    }
  }
  offerUndo({
    message: quoted(name) + ' moved to ' + quoted(to.at(-1) ?? 'On this browser') + '.',
    async undo() {
      try {
        undo()
        movedBack(name)
      } catch (cause) {
        if (!(cause instanceof UserFacingError)) throw cause
        void tell('Couldn’t undo', cause.message)
      }
    },
  })
}
const gone = () => new UserFacingError('It was moved or deleted since, so nothing was changed.')

/**
 * Move an item in Drive, after a question if that changes who can open it. Rejects if it didn't move or if that is
 * unknown, and returns nothing if the user said no. It goes on if the page that asked for it is left.
 */
export async function moveInDrive(target: Workspace, item: DriveFile, from: readonly DriveFile[], to: readonly DriveFile[]): Promise<Moved | undefined> {
  const { drive, signal } = target
  const name = itemName(item)
  const folder = to.at(-1)!
  const moved = await moveItem(drive, from, item, to, signal, change => ask({
    title: 'Move ' + quoted(name) + ' to ' + quoted(folder.name) + '?', message: change, action: 'Move',
  }, signal))
  if (!moved || signal.aborted) return moved
  // The answer to a change has no thumbnail.
  target.moved({ ...item, ...moved.file }, moved.from.at(-1)!, moved.to)
  offerUndo({
    message: quoted(name) + ' moved to ' + quoted(folder.name) + '.',
    // It names a file of this account.
    signal,
    async undo() {
      try {
        const { file, problem } = await undoMove(drive, moved, signal)
        target.moved({ ...item, ...file }, moved.to.at(-1)!, moved.from)
        if (problem) void tell('Check who has access', problem)
        else movedBack(name)
      } catch (cause) {
        if (!signal.aborted) void tell('Couldn’t undo', cause instanceof UserFacingError ? cause.message : 'Moving ' + quoted(name) + ' back was not confirmed. Check Drive.')
      }
    },
  })
  return moved
}
