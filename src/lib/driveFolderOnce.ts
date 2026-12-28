import type { Drive, DriveFile } from './drive'
import { AlreadyCreated, MissingFile, TrashedFile } from './driveErrors'
import { folderClaim } from './workStore'

/**
 * Create a folder once, however often it is tried. A folder has no content to compare, so an earlier one counts if it
 * is still where it was made. Isn't cancelled once it is sent, so that whoever looks next finds it listed.
 */
export async function createFolderOnce(drive: Drive, account: string, parent: string, name: string, signal: AbortSignal): Promise<DriveFile> {
  const { load, keep } = folderClaim(account, parent, name)
  const id = (await load())?.id ?? await drive.reserve(signal)
  await keep({ id, hashes: [] })
  signal.throwIfAborted()
  const folder = await drive.createFolder(parent, name, undefined, id).catch(async cause => {
    if (!(cause instanceof AlreadyCreated)) throw cause
    const earlier = await drive.metadata({ id }, signal).catch(now => {
      if (now instanceof MissingFile || now instanceof TrashedFile) return undefined
      throw now
    })
    return earlier?.parents?.includes(parent) ? earlier : undefined
  })
  // If that fails, the next try finds this same folder.
  await keep(undefined).catch(() => {})
  // Deleted or moved since, so this is a new one.
  return folder ?? createFolderOnce(drive, account, parent, name, signal)
}
