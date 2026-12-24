import { inherited, restoreAccess } from './driveSharing'
import { checkVideoSize } from './videoSize'
import { children, DriveError, everyPage, folderType, type ConnectedWorkspace, type Drive, type DriveFile } from './drive'
import { forgetTrashedFile, openDocument, saveEdits, uploadVideo } from './driveDocuments'
import type { Breakdown, DriveReference, YouTubeVideo } from './types'

export function isDocument(file: DriveFile) {
  return file.mimeType !== folderType && (file.name.endsWith('.breakdown') || file.mimeType === 'application/json')
}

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
export function videoReference(plan: Breakdown, { picked, link }: VideoKeys) {
  return plan.video?.kind === 'drive' ? withKey({ ...plan.video, resourceKey: undefined }, ...picked, plan.video, link) : undefined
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
export async function addFolder(drive: Drive, path: DriveFile[], name: string, signal: AbortSignal) {
  const parent = (await checkPath(drive, path, signal)).at(-1)!
  if (!parent.capabilities?.canAddChildren) throw new DriveError('Folder creation denied. Refresh Drive.')
  signal.throwIfAborted()
  return drive.createFolder(parent.id, name, signal)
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

export async function moveItem(
  drive: Drive, source: DriveFile[], item: DriveFile, destination: DriveFile[], signal: AbortSignal,
  report: (warning: string) => void = () => {},
) {
  const checked = await checkPath(drive, source, signal)
  const from = checked.at(-1)!
  const to = (await checkPath(drive, destination, signal)).at(-1)!
  const current = await drive.metadata(item, signal)
  if (source[0].id !== destination[0].id || destination.some(folder => folder.id === item.id)
    || from.id === to.id || !current.parents?.includes(from.id)) {
    throw new DriveError('Choose another destination in this library. Refresh if the item moved.')
  }
  // Shared folders are allowed. Drive itself refuses a move the user cannot make.
  if (!to.capabilities?.canAddChildren) throw new DriveError('Choose a writable destination.')
  signal.throwIfAborted()
  const leaving = checked.filter(folder => folder.shared && !destination.some(next => next.id === folder.id))
  if (!current.ownedByMe || !leaving.length) return drive.update(current, { addParents: to.id, removeParents: from.id }, signal)
  const previous = await inherited(drive, leaving, current, signal).catch(() => undefined)
  signal.throwIfAborted()
  const moved = await drive.update(current, { addParents: to.id, removeParents: from.id }, signal)
  if (!previous) report('Moved. Could not check inherited access. Review permissions in Drive.')
  else {
    const failed = await restoreAccess(drive, moved, previous, signal)
    if (failed.length) report('Moved. Could not confirm continued access. Check Drive for ' + failed.join(', ') + '.')
  }
  return moved
}

async function currentDocument(drive: Drive, file: DriveFile, signal: AbortSignal) {
  const current = await drive.metadata(file, signal)
  if (!file.sha256Checksum || current.sha256Checksum !== file.sha256Checksum) {
    throw new DriveError('Could not confirm the current Breakdown. Reopen it before trying again.')
  }
  return current
}

/** Returns the file if a Breakdown can use it as its Video. `problem` is what to say when it can't be downloaded. */
export function usableVideo(file: DriveFile, problem = 'Choose a downloadable video in Drive.') {
  if (!file.mimeType.startsWith('video/') || !file.capabilities?.canDownload) throw new DriveError(problem)
  checkVideoSize(Number(file.size))
  return file
}

export type VideoChoice = DriveReference | File | YouTubeVideo | null
/** What a Breakdown stores for a choice, after uploading a file. */
export async function chosenVideo(
  workspace: ConnectedWorkspace, choice: VideoChoice, signal: AbortSignal, report: (message: string) => void,
): Promise<Breakdown['video']> {
  if (!choice || 'kind' in choice) return choice
  if (choice instanceof File && !choice.type.startsWith('video/')) throw new DriveError('Choose a video file.')
  const { id, resourceKey } = usableVideo(choice instanceof File
    ? await uploadVideo(workspace, choice, signal, report)
    : await workspace.drive.metadata(choice, signal))
  return { kind: 'drive', id, resourceKey }
}

export async function changeVideo(
  workspace: ConnectedWorkspace, file: DriveFile, plan: Breakdown, choice: VideoChoice,
  signal: AbortSignal, report: (message: string) => void,
) {
  const { drive } = workspace
  const current = await currentDocument(drive, file, signal)
  if (!current.capabilities?.canEdit) throw new DriveError('Editing denied. Check Drive access.')
  const video = await chosenVideo(workspace, choice, signal, report)
  const snapshot = { ...plan, video, updatedAt: Date.now() }
  report('Saving video selection…')
  return { file: await saveEdits(drive, file, snapshot, signal, file.sha256Checksum), plan: snapshot }
}

export async function deleteDocument(drive: Drive, file: DriveFile, signal: AbortSignal) {
  const current = await currentDocument(drive, file, signal)
  if (!current.capabilities?.canTrash || !current.capabilities.canEdit) throw new DriveError('Cannot trash this Breakdown. Check Drive permissions.')
  signal.throwIfAborted()
  await drive.update(current, { trashed: true }, signal)
  forgetTrashedFile(current.id)
}

/** Every document known to this browser, read again for each check. A rejection keeps the video. */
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
  const known = await references()
  const candidates = new Map(known)
  const folders = [workspace.root, workspace.breakdowns, workspace.videos]
  const visited = new Set<string>()
  for (const folder of folders) {
    if (visited.has(folder.id)) continue
    visited.add(folder.id)
    const current = await drive.metadata(folder, signal)
    if (current.mimeType !== folderType) throw new DriveError('Check the workspace folders in Drive.')
    for (const file of await children(drive, current.id, signal)) {
      if (file.mimeType === folderType) folders.push(file)
      else if (isDocument(file)) candidates.set(file.id, file)
    }
  }
  for (const file of await sharedDocuments(drive, signal)) candidates.set(file.id, withKey(file, known.get(file.id)))
  const checked = new Set<string>()
  do {
    for (const candidate of candidates.values()) {
      signal.throwIfAborted()
      const { plan } = await openDocument(drive, candidate, signal)
      if (plan.video?.kind === 'drive' && plan.video.id === ref.id) return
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
) {
  const video = await unusedVideo(workspace, references, ref, signal)
  signal.throwIfAborted()
  if (!video || !await confirm(video)) return
  signal.throwIfAborted()
  const checked = await unusedVideo(workspace, references, ref, signal)
  if (!checked || checked.sha256Checksum !== video.sha256Checksum || checked.name !== video.name) {
    throw new VideoCleanupError('Usage or video details changed. Video kept.')
  }
  const latest = await workspace.drive.metadata(checked, signal)
  if (!latest.ownedByMe || !latest.capabilities?.canTrash || latest.sha256Checksum !== checked.sha256Checksum
    || latest.name !== checked.name || latest.mimeType !== checked.mimeType) throw new VideoCleanupError('Video changed. Video kept.')
  signal.throwIfAborted()
  try {
    await workspace.drive.update(latest, { trashed: true }, signal)
    forgetTrashedFile(latest.id)
  } catch {
    throw new VideoCleanupError('Could not confirm moving the video to trash. Check Drive.')
  }
}
