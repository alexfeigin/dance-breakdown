import type { DriveFile } from '../lib/drive/drive'
import { itemName } from '../lib/drive/driveLibrary'
import { type Moved, moveItem, undoMove } from '../lib/drive/driveMove'
import { samePath, type FolderPath } from '../lib/breakdown/folders'
import type { Breakdown } from '../lib/breakdown/types'
import { newId } from '../lib/ids'
import { explain, UserFacingError } from '../lib/userFacingError'
import { ask } from './confirmation'
import type { Workspace } from './driveWorkspace'
import { watchOver } from './driveWork'
import { tell } from './messages'
import { existingFolder, moveBreakdown, moveFolder } from './localFolders'
import { state } from './localState'
import { offerUndo } from './undo'
import { breakdownTitle, quoted } from '../lib/wording'

/*
 * The one move of the app, for the menu and for a dropped tile, on this browser and in Drive.
 * Each offers to undo it.
 */

const movedBack = (name: string) => quoted(name) + ' moved back.'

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
        tell(movedBack(name))
      } catch (cause) {
        const why = explain(cause)
        if (!why) throw cause
        tell('Couldn’t undo moving ' + quoted(name) + '. ' + why, { tone: 'error' })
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
  const { drive, signal, accountSignal } = target
  const name = itemName(item)
  const folder = to.at(-1)!
  /** After the move come requests about who has access. If the tab closes in between, or the account goes, the user hears of it later. */
  const watched = <T extends { problem?: string } | undefined>(step: Parameters<typeof watchOver<T>>[2]) =>
    watchOver(target, { kind: 'move', account: target.account.permissionId, of: item.id, move: newId(), name, going: true, at: Date.now() }, step)
  const moved = await watched(begin => moveItem(drive, from, item, to, signal, change => ask({
    title: 'Move ' + quoted(name) + ' to ' + quoted(folder.name) + '?', message: change, action: 'Move',
  }, signal), begin))
  if (!moved || signal.aborted) return moved
  // The answer to a change has no thumbnail.
  target.moved({ ...item, ...moved.file }, moved.from.at(-1)!, moved.to)
  offerUndo({
    message: quoted(name) + ' moved to ' + quoted(folder.name) + '.',
    // It names a file of this account, and needs the connection.
    signal,
    async undo() {
      try {
        const { file, problem } = await watched(async begin => {
          if (moved.added.length) await begin()
          return undoMove(drive, moved, signal)
        })
        target.moved({ ...item, ...file }, moved.to.at(-1)!, moved.from)
        tell(movedBack(name) + (problem ? ' ' + problem : ''), { tone: problem ? 'warning' : 'info', signal: accountSignal })
      } catch (cause) {
        tell('Couldn’t undo moving ' + quoted(name) + '. ' + (explain(cause) ?? 'It is not confirmed whether it moved back. Check Drive.'), { tone: 'error', signal: accountSignal })
      }
    },
  })
  return moved
}
