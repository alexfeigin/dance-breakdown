import { deleteItemForever, filesInside, isDocument, offerVideoTrash, restoreItem, trashItem, VideoCleanupError, videoUses } from '../lib/driveLibrary'
import { folderType, type DriveFile } from '../lib/drive'
import { forgetTrashedFile } from '../lib/driveDocuments'
import { hasDraft, newDrafts } from '../lib/driveDraft'
import { leasedWorkspace, leaseName, LeaseRefused, leasesSupported, requestLease, type EditLease } from '../lib/editLease'
import type { FolderPath } from '../lib/folders'
import type { Breakdown, DriveReference } from '../lib/types'
import { explain, UserFacingError } from '../lib/userFacingError'
import { fileSize } from '../lib/videoSize'
import { ask } from './confirmation'
import type { Workspace } from './drive'
import { tell } from './messages'
import { restoreLocal, trashLocal } from './store'
import { offerUndo } from './undo'
import { breakdownTitle } from '../lib/wording'

/*
 * The one Delete of the app, for the editor and every tile. It never asks: the item goes to the trash of
 * the place it is in, and a message offers to undo that. Deleting forever is only possible from the trash.
 */

const quoted = (name: string) => '“' + name + '”'
/** How an item in Drive is called in messages. */
export const itemName = (file: DriveFile) => isDocument(file) ? file.name.replace(/\.breakdown$/, '') : file.name
export const restoredMessage = (name: string, moved: boolean) =>
  quoted(name) + ' restored' + (moved ? ' to the top level, because its folder is gone.' : '.')

/** Delete a Breakdown, or a folder with everything in it, on this browser. Says itself what went wrong. Returns whether it is gone. */
export async function deleteLocal(item: Breakdown | FolderPath): Promise<boolean> {
  const folder = 'length' in item
  const name = folder ? item.at(-1)! : breakdownTitle(item.title)
  try {
    const deletion = await trashLocal(item)
    offerUndo({
      message: quoted(name) + (folder ? ' and everything in it' : '') + ' moved to trash.',
      ended: deletion.settle,
      async undo() {
        try {
          const { moved } = await restoreLocal(deletion.id, true)
          tell(restoredMessage(name, moved))
        } catch (cause) {
          tell('Couldn’t restore ' + quoted(name) + '. ' + (explain(cause) ?? 'Look for it in the Trash.'), { tone: 'error' })
        }
      },
    })
    return true
  } catch (cause) {
    tell(quoted(name) + ' was not deleted. ' + (explain(cause) ?? 'Check browser storage and retry.'), { tone: 'error' })
    return false
  }
}

/** A tile shows Drive's version. Acting on it would leave out, or orphan, edits that only this browser has. */
export function checkDraft(target: Workspace, file: DriveFile) {
  if (hasDraft(target.account.permissionId, file.id)) {
    throw new UserFacingError(quoted(file.name) + ' has unsaved edits in this browser. Open it to save or discard them first.')
  }
}

function checkDrafts(target: Workspace, item: DriveFile, documents: DriveFile[]) {
  for (const file of documents) checkDraft(target, file)
  const begun = newDrafts(target.account.permissionId).find(({ doc }) => doc.path.some(folder => folder.id === item.id))
  if (begun) throw new UserFacingError(quoted(breakdownTitle(begun.title)) + ' in this folder isn’t in Google Drive yet. Open or discard it first.')
}

/** A tab that is editing saves and hands over first, or refuses. */
async function takeEditing(target: Workspace, documents: DriveFile[], signal: AbortSignal) {
  const leases: EditLease[] = []
  if (!leasesSupported()) return leases
  try {
    for (const file of documents) {
      leases.push(await requestLease(leaseName(target.account.permissionId, file.id), async () => 'busy', signal).catch(cause => {
        throw cause instanceof LeaseRefused ? new UserFacingError(quoted(file.name) + ' was not deleted. ' + cause.message) : cause
      }))
    }
  } catch (cause) {
    leases.forEach(lease => lease.release())
    throw cause
  }
  return leases
}

/**
 * Delete a Breakdown, a folder with everything in it, or a Video in Drive, if it is still what `file` says.
 * Rejects if nothing was deleted, or if that is unknown. `held`: the page already has the lease for this Breakdown.
 */
export async function deleteInDrive(target: Workspace, file: DriveFile, signal: AbortSignal, held?: EditLease) {
  const folder = file.mimeType === folderType
  const inside = folder ? await filesInside(target.drive, [file], signal) : [file]
  const documents = inside.filter(isDocument)
  checkDrafts(target, file, documents)
  const leases = held ? [] : await takeEditing(target, documents, signal)
  try {
    // Another tab can have left its edits behind just now.
    checkDrafts(target, file, documents)
    // Every lease is checked again right before the request.
    const { drive } = [...leases, ...held ? [held] : []].reduce(leasedWorkspace, target)
    await trashItem(drive, file, signal)
  } finally {
    leases.forEach(lease => lease.release())
  }
  // It is in the trash, whatever happens to the page that asked for it.
  for (const item of inside) forgetTrashedFile(item.id)
  if (target.signal.aborted) return
  target.removed(file.id, folder ? inside : [])
  const name = itemName(file)
  const offer = offerUndo({
    message: quoted(name) + (folder ? ' and everything in it' : '') + ' moved to trash.',
    // It names a file of this account, and needs the connection.
    signal: target.signal,
    async undo() {
      try {
        const moved = await restoreInDrive(target, file)
        tell(restoredMessage(name, moved), { signal: target.accountSignal })
      } catch (cause) {
        tell('Couldn’t restore ' + quoted(name) + '. ' + (explain(cause) ?? 'That is not confirmed. Look for it in the Trash.'), { tone: 'error', signal: target.accountSignal })
      }
    },
  })
  const videos = new Set(inside.filter(item => item.mimeType.startsWith('video/')).map(item => item.id))
  if (videos.size) void offer.follow(describeUses(target, videos, folder))
}

/** The Breakdowns keep their Cuts and notes, but can't play it until it is restored. */
async function describeUses(target: Workspace, videos: ReadonlySet<string>, several: boolean) {
  const what = several ? 'the Videos in it' : 'it'
  try {
    const count = await videoUses(target, target.references, ref => target.documents.read(ref), videos, target.signal)
    if (count) return count === 1 ? '1 Breakdown uses ' + what + '.' : count + ' Breakdowns use ' + what + '.'
  } catch {
    return 'Could not check which Breakdowns use ' + what + '.'
  }
}

/** The questions of the trash itself. */
export function confirmForever(name: string, note: string, signal?: AbortSignal) {
  return ask({
    title: 'Delete forever?', message: quoted(name) + ' will be deleted' + note + '. This can’t be undone.',
    action: 'Delete forever', destructive: true,
  }, signal)
}

export async function restoreInDrive(target: Workspace, file: DriveFile) {
  const { file: restored, moved } = await restoreItem(target, file.id, target.signal)
  target.restored(restored)
  return moved
}
export async function deleteForeverInDrive(target: Workspace, file: DriveFile) {
  await deleteItemForever(target.drive, file.id, target.signal)
  target.purged(file.id)
}

/**
 * After a Breakdown stopped using this Video, offer to trash it if nothing else visible does.
 * Returns what went wrong, if anything. The Video is then kept or its state is said to be unknown.
 */
export async function offerUnusedVideo(target: Workspace, video: DriveReference, signal: AbortSignal) {
  try {
    const trashed = await offerVideoTrash(target, target.references, video, signal, found => ask({
      title: 'Keep the previous Video?',
      message: '“' + found.name + '” (' + fileSize(Number(found.size)) + '). No other use found in visible files. '
        + 'Others may still rely on this Video outside the visible workspace, including exported Breakdown files. '
        + 'Moving it to trash can break their playback.',
      cancelLabel: 'Keep Video', action: 'Move to trash', destructive: true,
    }, signal))
    if (trashed && !target.signal.aborted) target.removed(trashed.id)
  } catch (cause) {
    signal.throwIfAborted()
    return cause instanceof VideoCleanupError ? cause.message : 'Could not check all Video references. Video kept.'
  }
  signal.throwIfAborted()
}
