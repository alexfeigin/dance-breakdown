import { audience, inherited, removeAccess, restoreAccess, sameAudience, widened, type AddedAccess } from './driveSharing'
import { type Permission, children, everyPage, folderType, type ConnectedWorkspace, type Drive, type DriveFile } from './drive'
import { DriveError, FileUnavailable, cannotOpen } from './driveErrors'
import { checkVideoSize } from '../video/videoSize'
import { DamagedDocument, openDocument, saveEdits } from './driveDocuments'
import { createFolderOnce } from './driveFolderOnce'
import { uploadVideo } from './driveSave'
import type { Breakdown, DriveReference } from '../breakdown/types'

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

/**
 * Describes how a move changes inherited access, or returns nothing. Owners may
 * move shared items: this informs and never blocks.
 */
export function accessChange(source: readonly DriveFile[], destination: readonly DriveFile[], ownedByMe: boolean) {
  const shared = (path: readonly DriveFile[], other: readonly DriveFile[]) => path
    .filter(folder => folder.shared && !other.some(item => item.id === folder.id)).map(folder => '“' + folder.name + '”')
  const leaving = shared(source, destination)
  const joining = shared(destination, source)
  return [
    leaving.length && (ownedByMe
      ? 'We’ll try to keep access for people who use this item through ' + leaving.join(', ') + '. We’ll flag any access we can’t confirm.'
      : 'People with access to ' + leaving.join(', ') + ' may lose access to this item.'),
    joining.length && 'People with access to ' + joining.join(', ') + ' will gain access to it.',
  ].filter(Boolean).join(' ')
}

export interface Moved {
  file: DriveFile
  /** Both paths as they were at the move. */
  from: DriveFile[]
  to: DriveFile[]
  /** Who could open the old folder, unless that couldn't be read. */
  audience?: Permission[]
  /** Direct access the move gave to people who had it through the old folder. */
  added: AddedAccess[]
  /** The item moved, but this didn't go with it. */
  problem?: string
}

/**
 * Move an item within its library. `confirm` is asked if that changes who can open it, by the sharing Drive has
 * right now, and again if that changed while the question was open. Returns nothing if the answer is no.
 */
export async function moveItem(
  drive: Drive, source: readonly DriveFile[], item: DriveFile, destination: readonly DriveFile[], signal: AbortSignal,
  confirm: (change: string) => Promise<boolean>,
  /** Called before a move that also has to keep people's access. If it is cut off, the user must hear of that. */
  begin: () => Promise<unknown> = async () => {},
): Promise<Moved | undefined> {
  let agreed = ''
  for (;;) {
    const from = await checkPath(drive, source, signal)
    const to = await checkPath(drive, destination, signal)
    const [oldFolder, folder] = [from.at(-1)!, to.at(-1)!]
    const current = await drive.metadata(item, signal)
    if (from[0].id !== to[0].id || to.some(({ id }) => id === item.id)
      || oldFolder.id === folder.id || !current.parents?.includes(oldFolder.id)) {
      throw new DriveError('Choose another destination in this library. Refresh if the item moved.')
    }
    // Shared folders are allowed. Drive itself refuses a move the user cannot make.
    if (!folder.capabilities?.canAddChildren) throw new DriveError('Choose a writable destination.')
    const people = oldFolder.shared ? await audience(drive, oldFolder, signal) : []
    const same = !!oldFolder.shared && !!folder.shared && sameAudience(people, await audience(drive, folder, signal))
    const change = same ? '' : accessChange(from, to, !!current.ownedByMe)
    signal.throwIfAborted()
    if (change && change !== agreed) {
      if (!await confirm(change)) return
      agreed = change
      continue
    }
    const move = async () => ({ file: await drive.update(current, { addParents: folder.id, removeParents: oldFolder.id }, signal), from, to, audience: people })
    const leaving = same ? [] : from.filter(({ id, shared }) => shared && !to.some(next => next.id === id))
    if (!current.ownedByMe || !leaving.length) return { ...await move(), added: [] }
    const previous = await inherited(drive, leaving, current, signal).catch(() => undefined)
    await begin()
    signal.throwIfAborted()
    const moved = await move()
    if (!previous) return { ...moved, added: [], problem: 'Moved. Could not check inherited access. Review permissions in Drive.' }
    const { added, failed } = await restoreAccess(drive, moved.file, previous, signal)
    return {
      ...moved, added,
      problem: failed.length ? 'Moved. Could not confirm continued access. Check Drive for ' + failed.join(', ') + '.' : undefined,
    }
  }
}

/** Put a moved item back, and take back the access that the move added. Changes nothing if it moved on since, or if others could now see it there. */
export async function undoMove(drive: Drive, { file, from, to, audience: before, added }: Moved, signal: AbortSignal) {
  const back = await checkPath(drive, from, signal)
  const current = await drive.metadata(file, signal)
  const [folder, left] = [back.at(-1)!, to.at(-1)!]
  if (!current.parents?.includes(left.id)) throw new DriveError('It was moved again since, so nothing was changed.')
  if (folder.shared) {
    const now = await audience(drive, folder, signal)
    if (!before || !now) throw new DriveError('Could not check who can open “' + folder.name + '”, so nothing was changed. Use Move to folder instead.')
    if (widened(before, now)) throw new DriveError('“' + folder.name + '” was shared with more people since, so nothing was changed. Use Move to folder instead.')
  }
  if (!folder.capabilities?.canAddChildren) throw new DriveError('You can’t add to “' + folder.name + '” any more, so nothing was changed.')
  signal.throwIfAborted()
  const restored = await drive.update(current, { addParents: folder.id, removeParents: left.id }, signal)
  const failed = await removeAccess(drive, restored, added, signal)
  return {
    file: restored,
    problem: failed.length ? 'It is back in its folder. Could not take back the access that the move added. Check Drive for ' + failed.join(', ') + '.' : undefined,
  }
}

async function currentDocument(drive: Drive, file: DriveFile, signal: AbortSignal) {
  const current = await drive.metadata(file, signal)
  if (!file.sha256Checksum || current.sha256Checksum !== file.sha256Checksum) {
    throw new DriveError('Could not confirm the current Breakdown. Reopen it before trying again.')
  }
  return current
}

/** Returns the file if a Breakdown can use it as its Video. `problem` is what to say when it can't be downloaded. */
export function usableVideo(file: DriveFile, problem = 'Choose a downloadable Video in Drive.') {
  if (!file.mimeType.startsWith('video/') || !file.capabilities?.canDownload) throw new DriveError(problem)
  checkVideoSize(Number(file.size))
  return file
}

export type NewVideo = DriveReference | File | null
/** What a Breakdown stores for a choice, after uploading a file. */
export async function chosenVideo(
  workspace: ConnectedWorkspace, choice: NewVideo, signal: AbortSignal, report: (message: string) => void,
): Promise<Breakdown['video']> {
  if (!choice) return null
  if (choice instanceof File && !choice.type.startsWith('video/')) throw new DriveError('Choose a video file.')
  const { id, resourceKey } = usableVideo(choice instanceof File
    ? await uploadVideo(workspace, choice, signal, report)
    : await workspace.drive.metadata(choice, signal))
  return { kind: 'drive', id, resourceKey }
}

export async function changeVideo(
  workspace: ConnectedWorkspace, file: DriveFile, breakdown: Breakdown, choice: NewVideo,
  signal: AbortSignal, report: (message: string) => void,
) {
  const { drive } = workspace
  const current = await currentDocument(drive, file, signal)
  if (!current.capabilities?.canEdit) throw new DriveError('Editing denied. Check Drive access.')
  const video = await chosenVideo(workspace, choice, signal, report)
  const snapshot = { ...breakdown, video, updatedAt: Date.now() }
  report('Saving Video selection…')
  return { file: await saveEdits(drive, file, snapshot, signal, file.sha256Checksum), breakdown: snapshot }
}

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

/** Every Breakdown that is known to be able to use a Video. */
async function possibleUsers(workspace: ConnectedWorkspace, known: ReadonlyMap<string, DriveReference>, signal: AbortSignal) {
  const { drive, root, breakdowns, videos } = workspace
  const result = new Map(known)
  for (const file of (await filesInside(drive, [root, breakdowns, videos], signal)).filter(isDocument)) result.set(file.id, file)
  for (const file of await sharedDocuments(drive, signal)) result.set(file.id, withKey(file, known.get(file.id)))
  return result
}

/** How many Breakdowns use any of these Videos. Rejects when that can't be told. */
export async function videoUses(
  workspace: ConnectedWorkspace, references: References, read: (ref: DriveReference) => Promise<{ breakdown: Breakdown }>,
  videos: ReadonlySet<string>, signal: AbortSignal,
) {
  const queue = (await possibleUsers(workspace, await references(), signal)).values()
  let count = 0
  async function worker() {
    for (const ref of queue) {
      signal.throwIfAborted()
      const breakdown = await read(ref).then(result => result.breakdown, cause => {
        // It can't be opened, so nobody here plays a Video with it.
        if (cannotOpen(cause) || cause instanceof DamagedDocument) return undefined
        throw cause
      })
      if (breakdown?.video?.kind === 'drive' && videos.has(breakdown.video.id)) count++
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  return count
}

/** Every document known to this browser, read again for each check. A rejection keeps the Video. */
type References = () => Promise<ReadonlyMap<string, DriveReference>>

// Check live documents, including shared ones and previously opened files outside the library.
// The shared list is read here because this browser may not have loaded it yet.
// Any unreadable candidate or incomplete listing stops cleanup before a prompt.
async function unusedVideo(
  workspace: ConnectedWorkspace, references: References, ref: DriveReference, signal: AbortSignal,
) {
  const { drive } = workspace
  const video = await drive.metadata(ref, signal)
  if (!video.ownedByMe || !video.capabilities?.canTrash || !video.mimeType.startsWith('video/')
    || !video.size || !video.sha256Checksum) return
  const candidates = await possibleUsers(workspace, await references(), signal)
  const checked = new Set<string>()
  do {
    for (const candidate of candidates.values()) {
      signal.throwIfAborted()
      const { breakdown } = await openDocument(drive, candidate, signal)
      if (breakdown.video?.kind === 'drive' && breakdown.video.id === ref.id) return
      checked.add(candidate.id)
    }
    // Another tab can open a Breakdown while Drive answers.
    candidates.clear()
    for (const [id, file] of await references()) if (!checked.has(id)) candidates.set(id, file)
  } while (candidates.size)
  return { ...video }
}

export class VideoCleanupError extends DriveError {}

export async function offerVideoTrash(
  workspace: ConnectedWorkspace, references: References, ref: DriveReference, signal: AbortSignal,
  confirm: (video: DriveFile) => Promise<boolean>,
): Promise<DriveFile | undefined> {
  const video = await unusedVideo(workspace, references, ref, signal)
  signal.throwIfAborted()
  if (!video || !await confirm(video)) return
  signal.throwIfAborted()
  const checked = await unusedVideo(workspace, references, ref, signal)
  if (!checked || checked.sha256Checksum !== video.sha256Checksum || checked.name !== video.name) {
    throw new VideoCleanupError('Usage or Video details changed. Video kept.')
  }
  const latest = await workspace.drive.metadata(checked, signal)
  if (!latest.ownedByMe || !latest.capabilities?.canTrash || latest.sha256Checksum !== checked.sha256Checksum
    || latest.name !== checked.name || latest.mimeType !== checked.mimeType) throw new VideoCleanupError('Video changed. Video kept.')
  signal.throwIfAborted()
  try {
    await workspace.drive.update(latest, { trashed: true }, signal)
    return latest
  } catch {
    throw new VideoCleanupError('Could not confirm moving the Video to trash. Check Drive.')
  }
}
