import type { Breakdown, DriveReference } from '../breakdown/types'
import type { ConnectedWorkspace, DriveFile } from './drive'
import { DamagedDocument, openDocument } from './driveDocuments'
import { cannotOpen, DriveError } from './driveErrors'
import { filesInside, isDocument, sharedDocuments, withKey } from './driveLibrary'

/** Every document known to this browser, read again for each check. A rejection keeps the Video. */
type References = () => Promise<ReadonlyMap<string, DriveReference>>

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
