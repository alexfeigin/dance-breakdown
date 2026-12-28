import { children, folderType, type ConnectedWorkspace, type Drive, type DriveFile } from './drive'
import { AccessLost, AlreadyCreated, DriveError, GrantExpired, MissingFile, TrashedFile } from './driveErrors'
import { exclusively } from './locks'
import { sameName, type FolderPath } from './folders'
import { drivePrefix } from './storageKeys'
import type { DriveReference } from './types'

/*
 * Where a Local Breakdown's folder is in the Drive Workspace. An existing folder is
 * always reused, and only the ones Drive certainly doesn't have are created.
 */

type Library = Pick<ConnectedWorkspace, 'drive' | 'breakdowns' | 'account'>

/** What a path leads to right now. Looking it up changes nothing in Drive. */
export interface Destination {
  path: FolderPath
  /** The Breakdowns folder and the folders of the path that exist, in order. */
  found: DriveFile[]
  /** Names to create, one inside the other, in the last folder found. */
  missing: string[]
  /** Several folders have the next name. The user picks one. */
  several?: DriveFile[]
  /** Other people can open this folder of the path. New saves are private, so they go to Breakdowns instead. */
  shared?: DriveFile
}

export const isPrivate = (folder: DriveFile) => folder.ownedByMe === true && folder.shared === false

/** Only a private, owned folder takes a new save or a folder made for one. */
export async function checkFolder(drive: Drive, folder: DriveFile, signal: AbortSignal) {
  const current = await drive.metadata(folder, signal)
  if (current.mimeType !== folderType || !isPrivate(current)) {
    throw new DriveError('Choose a private, owned Drive workspace before saving. Check folder sharing in Drive.')
  }
}

/**
 * Follow a path from the Breakdowns folder. `chosen` has the folder the user picked
 * for a part of the path, by its position. It is used whatever its name is.
 * Rejects if any listing fails or is incomplete, so a folder never counts as missing by mistake.
 */
export async function findDestination(
  { drive, breakdowns }: Library, path: FolderPath, chosen: readonly (DriveReference | undefined)[], signal: AbortSignal,
): Promise<Destination> {
  const found = [breakdowns]
  for (const [i, name] of path.entries()) {
    const parent = found.at(-1)!
    let folder: DriveFile
    if (chosen[i]) {
      folder = await drive.metadata(chosen[i], signal)
      if (folder.mimeType !== folderType || !folder.parents?.includes(parent.id)) {
        throw new DriveError('Choose a folder directly inside “' + parent.name + '”. If it was moved, save again.')
      }
    } else {
      const folders = (await children(drive, parent.id, signal)).filter(file => file.mimeType === folderType && sameName(file.name, name))
      const exact = folders.filter(file => file.name === name)
      const matches = exact.length ? exact : folders
      if (!matches.length) return { path, found, missing: path.slice(i) }
      if (matches.length > 1) return { path, found, missing: [], several: matches }
      folder = matches[0]
    }
    if (!isPrivate(folder)) return { path, found: [breakdowns], missing: [], shared: folder }
    found.push(folder)
  }
  return { path, found, missing: [] }
}

/** Look again before writing. Stops if the save would go anywhere else than the user confirmed. */
export async function confirmDestination(library: Library, confirmed: Destination, signal: AbortSignal): Promise<Destination> {
  if (confirmed.shared || !confirmed.path.length) return confirmed
  const current = await findDestination(library, confirmed.path, confirmed.found.slice(1), signal)
  if (current.several || current.shared) throw new DriveError('The folders in Drive changed. Save again to check where it goes.')
  return current
}

export const folderKey = (parent: string, name: string) => parent + '/' + name

/**
 * The folders of a confirmed destination, creating those still missing. One save at a
 * time per account, across tabs, so two saves can't both create the same folder. `reserved` has the ID of each
 * folder that was asked for, and `keep` stores it before Drive is asked. A retry can come before Drive lists the folder.
 */
export async function openDestination(
  library: Library, confirmed: Destination, reserved: Record<string, string>, keep: () => unknown, signal: AbortSignal,
): Promise<DriveFile[]> {
  if (!confirmed.missing.length) return (await confirmDestination(library, confirmed, signal)).found
  const { drive } = library
  async function create(parent: DriveFile, name: string) {
    const key = folderKey(parent.id, name)
    if (!reserved[key]) {
      reserved[key] = await drive.reserve(signal)
      await keep()
    }
    const id = reserved[key]
    signal.throwIfAborted()
    try {
      // Not cancelled with the save, so that the next one finds it listed.
      return await drive.createFolder(parent.id, name, undefined, id).catch(cause => {
        if (cause instanceof AlreadyCreated) return drive.metadata({ id }, signal)
        throw cause
      })
    } catch (cause) {
      if (cause instanceof TrashedFile || cause instanceof MissingFile) {
        // Created earlier and deleted since. The next try asks for a new one.
        delete reserved[key]
        await keep()
      }
      throw cause
    }
  }
  return exclusively(drivePrefix + library.account.permissionId + ':folders', signal, async () => {
    // What another save created meanwhile is found here.
    const { found, missing } = await confirmDestination(library, confirmed, signal)
    if (missing.length) await checkFolder(drive, found.at(-1)!, signal)
    for (const name of missing) found.push(await create(found.at(-1)!, name))
    signal.throwIfAborted()
    return found
  })
}

/**
 * The folder names between Breakdowns and a file this account owns. None when the file is
 * someone else's or outside the library, or when Drive won't show a folder above it.
 */
export async function folderPathOf(
  { drive, breakdowns }: Pick<Library, 'drive' | 'breakdowns'>, file: DriveFile, signal: AbortSignal,
): Promise<string[]> {
  if (!file.ownedByMe) return []
  const names: string[] = []
  const seen = new Set<string>()
  let id = file.parents?.[0]
  while (id !== breakdowns.id) {
    if (!id || seen.has(id)) return []
    seen.add(id)
    try {
      const folder = await drive.metadata({ id }, signal)
      names.unshift(folder.name.trim() || 'Untitled folder')
      id = folder.parents?.[0]
    } catch (cause) {
      // An expired sign-in or a lost connection says nothing about the folder.
      if (cause instanceof AccessLost && !(cause instanceof GrantExpired)) return []
      throw cause
    }
  }
  return names
}
