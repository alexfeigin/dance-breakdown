import { DriveError, type ConnectedWorkspace, type Drive, type DriveFile } from './drive'
import { AccessLost } from './driveResponse'
import { checkDestination, copyVideo, createDocument, CreatedFileShared, isReserved, openDocument } from './driveDocuments'
import { MissingFile, TrashedFile } from './fileTransfers'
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

export class EarlierCopyFound extends DriveError {
  constructor(readonly file: DriveFile, videoShared: boolean) {
    super('An earlier copy did reach your Drive as “' + file.name + '”.' + (file.shared === false ? '' : ' It is now shared.')
      + (videoShared ? ' Its video is now shared.' : '')
      + ' Open it from Breakdowns, or save again for another copy.')
  }
}

interface Unfinished {
  /** The source content, recording and choice this copy was started for. */
  revision: string
  copy: Breakdown
  videoId?: string
  document?: { id: string; hash: string }
}

// One unfinished copy per account and source document. It keeps its identity across
// failures, cancellation and reconnecting, so a retry continues it. Confirming it, or
// telling the user what became of it, ends it: copying again is then deliberate.
const unfinished = new Map<string, Unfinished>()

/**
 * Settle an unfinished copy before any new write. Its document may have reached Drive
 * without a response. If so, and a retry could not simply confirm it as asked, name it
 * instead of quietly adding another.
 */
async function resume(drive: Drive, slot: string, revision: string, signal: AbortSignal) {
  const entry = unfinished.get(slot)
  if (!entry) return
  const find = (id: string) => drive.metadata({ id }, signal).catch(cause => {
    if (cause instanceof MissingFile) return undefined
    if (cause instanceof TrashedFile) return 'trashed' as const
    // Expired or uncertain access says nothing about the copy. Keep it for the next retry.
    throw cause
  })
  const { document, videoId } = entry
  const landed = document && (isReserved(document.id) ? await find(document.id) : 'trashed')
  if (landed && landed !== 'trashed') {
    const video = videoId ? await find(videoId) : undefined
    const intact = !videoId || (typeof video === 'object' && video.shared === false)
    if (entry.revision === revision && landed.sha256Checksum === document.hash && landed.shared === false && intact) return entry
    unfinished.delete(slot)
    throw new EarlierCopyFound({ ...landed }, typeof video === 'object' && video.shared !== false)
  }
  if (entry.revision === revision && landed !== 'trashed') return entry
  unfinished.delete(slot)
}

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
  const slot = JSON.stringify([account.permissionId, source.file.id])
  const { id, resourceKey, sha256Checksum, size } = current.video ?? {}
  const revision = JSON.stringify([current.plan, choice,
    choice === 'reuse' && [id, resourceKey], choice === 'copy' && [id, sha256Checksum, size]])
  const entry: Unfinished = await resume(drive, slot, revision, signal)
    ?? { revision, copy: copyContent(current.plan, { title: (current.plan.title || 'Untitled') + ' (copy)' }) }
  unfinished.set(slot, entry)
  const { copy } = entry
  await checkDestination(workspace, copy, signal)

  let video = copy.video
  if (video?.kind === 'drive') {
    if (choice === 'copy') {
      report('Copying video in Drive…')
      const copied = await copyVideo(workspace, current.video!, copy.id, signal).catch(cause => {
        if (cause instanceof CreatedFileShared) unfinished.delete(slot)
        throw cause
      })
      entry.videoId = copied.id
      video = { kind: 'drive', id: copied.id, resourceKey: copied.resourceKey }
    } else if (choice === 'reuse') video = { ...video, resourceKey: current.video!.resourceKey }
    else video = null
  }
  try {
    signal.throwIfAborted()
    report('Saving Breakdown…')
    const saved = await createDocument(workspace, { ...copy, video }, signal, (id, hash) => { entry.document = { id, hash } })
    unfinished.delete(slot)
    return saved
  } catch (cause) {
    if (cause instanceof CreatedFileShared) {
      unfinished.delete(slot)
      throw cause
    }
    if (choice !== 'copy' || video?.kind !== 'drive') throw cause
    throw new DriveError((cause instanceof DriveError ? cause.message : 'Breakdown not confirmed.')
      + ' The video copy finished and is in your Videos folder. Retry to use it.')
  }
}
