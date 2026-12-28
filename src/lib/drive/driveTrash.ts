import type { ConnectedWorkspace, Drive, DriveFile } from './drive'
import { currentDocument } from './driveDocuments'
import { DriveError, FileUnavailable } from './driveErrors'
import { isDocument } from './driveLibrary'

export async function deleteDocument(drive: Drive, file: DriveFile, signal: AbortSignal) {
  const current = await currentDocument(drive, file, signal)
  if (!current.capabilities?.canTrash || !current.capabilities.canEdit) throw new DriveError('Cannot trash this Breakdown. Check Drive permissions.')
  signal.throwIfAborted()
  await drive.update(current, { trashed: true }, signal)
}

/** Move a folder, a Video or another file to Drive's trash, if it is still what the tile shows. A Breakdown uses `deleteDocument`. */
export async function trashItem(drive: Drive, listed: DriveFile, signal: AbortSignal) {
  if (isDocument(listed)) return deleteDocument(drive, listed, signal)
  const current = await drive.metadata(listed, signal)
  if (current.name !== listed.name || current.sha256Checksum !== listed.sha256Checksum || current.parents?.[0] !== listed.parents?.[0]) {
    throw new DriveError('“' + listed.name + '” changed in Drive, so it was not deleted. Refresh to check it, then delete it again.')
  }
  if (!current.capabilities?.canTrash) throw new DriveError('Cannot trash “' + listed.name + '”. Check Drive permissions.')
  signal.throwIfAborted()
  await drive.update(current, { trashed: true }, signal)
}

/** A file in the trash. Drive's `metadata` refuses those. */
async function trashedFile(drive: Drive, id: string, signal: AbortSignal) {
  const file = await drive.get(id).catch(cause => {
    if (cause instanceof FileUnavailable) throw new DriveError('It was deleted forever, or you no longer have access to it.')
    throw cause
  })
  signal.throwIfAborted()
  if (!file.trashed) throw new DriveError('It was already restored.')
  // Restored elsewhere, and then its folder was deleted. It belongs to that folder now.
  if (!file.explicitlyTrashed) throw new DriveError('It is now part of a folder in the trash. Restore or delete that folder.')
  return file
}

/**
 * Take a file or folder out of Drive's trash, into its old folder. If that is in the trash too, Drive would
 * put it at the top of My Drive, outside the library. It goes to the top of its library instead, in the same step.
 */
export async function restoreItem(
  { drive, videos, breakdowns }: Pick<ConnectedWorkspace, 'drive' | 'videos' | 'breakdowns'>, id: string, signal: AbortSignal,
) {
  const file = await trashedFile(drive, id, signal)
  if (file.capabilities?.canUntrash === false) throw new DriveError('Drive doesn’t allow you to restore it.')
  let library = file.mimeType.startsWith('video/') ? videos : breakdowns
  // Every folder on the way up counts. Drive marks what is inside a trashed folder only a little later.
  let gone = !!file.ownedByMe && !file.parents?.length
  const seen = new Set<string>()
  for (let next = file.parents?.[0]; next && !seen.has(next);) {
    seen.add(next)
    let folder: DriveFile
    try {
      folder = await drive.get(next)
    } catch (cause) {
      // Outside what this app can see. The item goes back there.
      if (cause instanceof FileUnavailable) break
      throw cause
    }
    signal.throwIfAborted()
    const root = [videos, breakdowns].find(item => item.id === folder.id)
    if (root && folder.trashed) throw new DriveError('The “' + folder.name + '” folder is in the trash too. Restore that first.')
    gone ||= !!folder.trashed
    if (root) {
      library = root
      break
    }
    next = folder.parents?.[0]
  }
  signal.throwIfAborted()
  const [parent] = file.parents ?? []
  const restored = await drive.update(file, gone ? { trashed: false, addParents: library.id, removeParents: parent } : { trashed: false }, signal)
  const [landed] = restored.parents ?? []
  if (gone || !file.ownedByMe || (landed && landed === parent)) return { file: restored, moved: gone }
  // The old folder doesn't exist any more, and Drive chose another place, outside the library.
  try {
    return { file: await drive.update(restored, { addParents: library.id, removeParents: landed }, signal), moved: true }
  } catch {
    signal.throwIfAborted()
    throw new DriveError('Drive restored it outside the library, because its folder is gone. Find it in My Drive and move it to “' + library.name + '”.')
  }
}

export async function deleteItemForever(drive: Drive, id: string, signal: AbortSignal) {
  const file = await trashedFile(drive, id, signal)
  if (!file.capabilities?.canDelete) throw new DriveError('Only the owner can delete it forever.')
  await drive.deleteForever(file, signal)
}
