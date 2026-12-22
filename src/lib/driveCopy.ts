import { DriveError, type ConnectedWorkspace, type Drive, type DriveFile } from './drive'
import { AccessLost } from './driveResponse'
import { checkDestination, copyVideo, createDocument, openDocument } from './driveDocuments'
import { copyContent } from './seed'
import type { Breakdown, DriveReference } from './types'
import { exceedsVideoLimit, videoLimitLabel } from './videoSize'

/** What happens to a linked Drive Video. The user picks one, and a failure never falls back to another. */
export type VideoChoice = 'reuse' | 'copy' | 'download' | 'none'

/** A Breakdown and its Video, checked separately because their Drive rights can differ. */
export interface CopySource {
  file: DriveFile
  plan: Breakdown
  video?: DriveFile
  /** Why the linked Video could not be read. */
  problem?: string
}

export async function readCopySource(
  drive: Drive, ref: DriveReference, signal: AbortSignal, cached?: { file: DriveFile; plan: Breakdown },
): Promise<CopySource> {
  const { file, plan } = await openDocument(drive, ref, signal, cached)
  const source = { file: { ...file }, plan }
  if (plan.video?.kind !== 'drive') return source
  try {
    return { ...source, video: { ...await drive.metadata(plan.video, signal) } }
  } catch (cause) {
    signal.throwIfAborted()
    return { ...source, problem: cause instanceof AccessLost
      ? 'Video missing or inaccessible. Close this to authorize it or request access.'
      : 'Could not check the video. Check again before copying it.' }
  }
}

/** Why Drive won't allow a copy or a use of the Video. Undefined means it is available. */
export function restriction({ file, video, problem }: CopySource, action: 'drive' | VideoChoice): string | undefined {
  if (action === 'none') return
  if (action === 'drive') {
    return file.capabilities?.canCopy ? undefined : 'Drive doesn’t allow you to copy this Breakdown. Ask its owner.'
  }
  if (!video) return problem ?? 'No Drive video.'
  if (!video.capabilities?.canDownload) return 'Drive doesn’t allow you to download this video. Ask its owner.'
  if (action === 'reuse') return
  if (exceedsVideoLimit(Number(video.size))) return `This video exceeds the ${videoLimitLabel} limit.`
  if (action === 'copy') {
    if (!video.capabilities.canCopy) return 'Drive doesn’t allow you to copy this video. Ask its owner.'
    if (!video.sha256Checksum || !video.size) return 'Drive cannot confirm this video’s size yet. Try again later.'
  }
}

export class CopySourceChanged extends DriveError {
  constructor(readonly current: CopySource) {
    super('The Breakdown or its video changed in Drive. Review your choices and try again.')
  }
}

/** Read both files again right before writing. The user confirmed a specific revision, size and set of rights. */
export async function confirmCopySource(drive: Drive, source: CopySource, choice: VideoChoice, signal: AbortSignal) {
  const current = await readCopySource(drive, source.file, signal, source)
  const revision = ({ plan, video }: CopySource) =>
    JSON.stringify([plan, choice !== 'none' && [video?.id, video?.sha256Checksum, video?.size, video?.ownedByMe]])
  if (revision(source) !== revision(current)) throw new CopySourceChanged(current)
  const denied = current.plan.video?.kind === 'drive' && restriction(current, choice)
  if (denied) throw new DriveError(denied)
  return current
}

// The new Breakdown stays the same across failures, cancellation and reconnecting,
// so a retry continues that copy. A confirmed copy ends it: copying again is deliberate.
const unfinished = new Map<string, Breakdown>()

export async function copyToDrive(
  workspace: ConnectedWorkspace, source: CopySource, choice: VideoChoice,
  signal: AbortSignal, report: (message: string) => void,
) {
  signal = AbortSignal.any([workspace.signal, signal])
  signal.throwIfAborted()
  const { drive, account } = workspace
  report('Checking access…')
  const current = await confirmCopySource(drive, source, choice, signal)
  const denied = restriction(current, 'drive')
  if (denied) throw new DriveError(denied)
  const key = JSON.stringify([account.permissionId, source.file.id, current.plan, choice])
  const copy = unfinished.get(key) ?? copyContent(current.plan, { title: (current.plan.title || 'Untitled') + ' (copy)' })
  unfinished.set(key, copy)
  await checkDestination(workspace, copy, signal)

  let video = copy.video
  if (video?.kind === 'drive') {
    if (choice === 'copy') {
      report('Copying video in Drive…')
      const { id, resourceKey } = await copyVideo(workspace, current.video!, copy.id, signal)
      video = { kind: 'drive', id, resourceKey }
    } else if (choice === 'reuse') video = { ...video, resourceKey: current.video!.resourceKey }
    else video = null
  }
  try {
    signal.throwIfAborted()
    report('Saving Breakdown…')
    const saved = await createDocument(workspace, { ...copy, video }, signal)
    unfinished.delete(key)
    return saved
  } catch (cause) {
    if (choice !== 'copy' || video?.kind !== 'drive') throw cause
    throw new DriveError((cause instanceof DriveError ? cause.message : 'Breakdown not confirmed.')
      + ' The video copy finished and is in your Videos folder. Retry to use it.')
  }
}
