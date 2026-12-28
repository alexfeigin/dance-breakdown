import type { Breakdown, DriveReference } from '../breakdown/types'
import { children, type ConnectedWorkspace, type Drive, type DriveFile, everyPage, folderType } from './drive'
import { DriveError } from './driveErrors'
import { createFolderOnce } from './driveFolderOnce'

export function isDocument(file: DriveFile) {
  return file.mimeType !== folderType && (file.name.endsWith('.breakdown') || file.mimeType === 'application/json')
}

/** How the app calls a file or folder in Drive. */
export const itemName = (file: DriveFile) => isDocument(file) ? file.name.replace(/\.breakdown$/, '') : file.name

/** Drive can leave the resource key out. Take it from the first other reference to the same file that has one. */
export function withKey<T extends DriveReference>(file: T, ...known: Array<DriveReference | undefined>): T {
  return { ...file, resourceKey: file.resourceKey ?? known.find(item => item?.id === file.id && item.resourceKey)?.resourceKey }
}

/** Where a Video's resource key can come from, besides the Breakdown itself. */
export interface VideoKeys {
  /** Files this account chose in Google Picker, newest first. */
  picked: readonly DriveReference[]
  /** The Video a link named. It can be outdated. */
  link?: DriveReference
}

/** The Video a Breakdown names, with the key for requests: from Picker, then the Breakdown, then a link to the same Video. */
export function videoReference(breakdown: Breakdown, { picked, link }: VideoKeys) {
  return breakdown.video?.kind === 'drive' ? withKey({ ...breakdown.video, resourceKey: undefined }, ...picked, breakdown.video, link) : undefined
}

/** Breakdowns shared with this account, from Google Drive's own list. */
export async function sharedDocuments(drive: Drive, signal: AbortSignal) {
  return (await everyPage((token, attempt) => drive.listShared(token, attempt), signal)).filter(isDocument)
}

/** Every Breakdown this account viewed, newest first, from Google Drive's own record. Reads a page only when it is needed. */
export async function* viewedDocuments(drive: Drive, signal: AbortSignal) {
  let token: string | undefined
  do {
    const page = await drive.listViewed(token, signal)
    signal.throwIfAborted()
    if (page.incompleteSearch) throw new DriveError('Drive returned incomplete results. Try again.')
    const viewed = page.files.filter(file => file.viewedByMeTime)
    yield* viewed.filter(isDocument)
    // Files never viewed sort last, so the first one ends the search.
    token = viewed.length === page.files.length ? page.nextPageToken : undefined
  } while (token)
}

export async function checkPath(drive: Drive, path: readonly DriveReference[], signal: AbortSignal) {
  const result: DriveFile[] = []
  for (const folder of path) {
    const current = await drive.metadata(folder, signal)
    const parent = result.at(-1)
    if (current.mimeType !== folderType || (parent && !current.parents?.includes(parent.id))) {
      throw new DriveError('Folder moved. Browse again from the library root.')
    }
    result.push(current)
  }
  signal.throwIfAborted()
  return result
}

/** Folders inside a library. Workspace folders belong to `discoverWorkspace`. */
export async function addFolder({ drive, account }: Pick<ConnectedWorkspace, 'drive' | 'account'>, path: DriveFile[], name: string, signal: AbortSignal) {
  const parent = (await checkPath(drive, path, signal)).at(-1)!
  if (!parent.capabilities?.canAddChildren) throw new DriveError('Folder creation denied. Refresh Drive.')
  signal.throwIfAborted()
  return createFolderOnce(drive, account.permissionId, parent.id, name, signal)
}

/** Every file and folder in these folders, at any depth. Fails if one can't be read in full. */
export async function filesInside(drive: Drive, roots: readonly DriveFile[], signal: AbortSignal) {
  const items: DriveFile[] = []
  const folders = [...roots]
  const visited = new Set<string>()
  for (const folder of folders) {
    if (visited.has(folder.id)) continue
    visited.add(folder.id)
    const current = await drive.metadata(folder, signal)
    if (current.mimeType !== folderType) throw new DriveError('Check the workspace folders in Drive.')
    for (const file of await children(drive, current.id, signal)) {
      items.push(file)
      if (file.mimeType === folderType) folders.push(file)
    }
  }
  return items
}
