import type { ConnectedWorkspace, Drive, DriveFile } from './drive'
import { AccessLost, DriveError, GrantExpired, isPassing } from './driveErrors'
import { checksum, documentFile, holdsDocument, openDocument, type DriveDocument } from './driveDocuments'
import { createOnce, EarlierFileFound, outcomeOf } from './driveOnce'
import { checkDestination } from './driveSave'
import type { CopyWork } from './workState'
import { checkFolder } from './driveFolders'
import { videoReference, type VideoKeys } from './driveLibrary'
import { newId } from '../ids'
import { copyContent } from '../breakdown/seed'
import type { PlayingVideo } from './driveVideo'
import type { Breakdown, DriveReference } from '../breakdown/types'
import { exceedsVideoLimit, videoLimitLabel } from '../video/videoSize'
import { breakdownTitle } from '../wording'
import { untilAny } from '../signals'

/** What happens to a linked Drive Video. The user picks one, and a failure never falls back to another. */
export type VideoChoice = 'reuse' | 'copy' | 'download' | 'none'

/** A Breakdown and its Video, checked separately because their Drive rights can differ. */
export interface CopySource extends DriveDocument {
  video?: DriveFile
  /** Why the linked Video could not be read. */
  problem?: string
  /** Set if that says nothing about the Video, such as a lost connection. Then what the source is isn't known. */
  unread?: unknown
  /** Where the Video's key was looked for, so later reads look there too. */
  keys?: VideoKeys
}

export async function readCopySource(
  drive: Drive, ref: DriveReference, signal: AbortSignal, cached?: DriveDocument, keys?: VideoKeys,
): Promise<CopySource> {
  const { file, breakdown, older, sameAs } = await openDocument(drive, ref, signal, cached)
  const source = { file: { ...file }, breakdown, older, sameAs, keys }
  const linked = videoReference(breakdown, keys ?? { picked: [] })
  if (!linked) return source
  try {
    return { ...source, video: { ...await drive.metadata(linked, signal) } }
  } catch (cause) {
    signal.throwIfAborted()
    return { ...source, unread: isPassing(cause) || cause instanceof GrantExpired ? cause : undefined, problem: cause instanceof AccessLost
      ? 'Video missing or inaccessible. Close this to authorize it or request access.'
      : 'Could not check the Video. Check again before copying it.' }
  }
}

/** Why Drive won't allow a copy or a use of the Video. Undefined means it is available. */
export function restriction({ file, video, problem }: CopySource, action: 'drive' | VideoChoice): string | undefined {
  if (action === 'none') return
  if (action === 'drive') {
    return file.capabilities?.canCopy ? undefined : 'Drive doesn’t allow you to copy this Breakdown. Ask its owner.'
  }
  if (!video) return problem ?? 'No Drive Video.'
  if (!video.capabilities?.canDownload) return 'Drive doesn’t allow you to download this Video. Ask its owner.'
  if (action === 'reuse') return
  if (exceedsVideoLimit(Number(video.size))) return `This Video exceeds the ${videoLimitLabel} limit.`
  if (action === 'copy') {
    if (!video.capabilities.canCopy) return 'Drive doesn’t allow you to copy this Video. Ask its owner.'
    if (!video.sha256Checksum || !video.size) return 'Drive cannot confirm this Video’s size yet. Try again later.'
  }
}

export class CopySourceChanged extends DriveError {
  constructor(readonly current: CopySource) {
    super('The Breakdown or its Video changed in Drive. Review your choices and try again.')
  }
}

/** Which recording a file holds. Without a checksum, Drive's revision is the best evidence. */
function recording(video: DriveFile) {
  return [video.id, video.size, video.sha256Checksum ?? video.headRevisionId]
}

/** Whether downloaded bytes are the recording in `video`. */
export function isRecording(video: DriveFile, { size, checksum, revision }: PlayingVideo) {
  return (!video.size || Number(video.size) === size) && (video.sha256Checksum ?? video.headRevisionId) === (checksum ?? revision)
}

/** Read both files again right before writing. The user confirmed a specific revision, size and set of rights. */
export async function confirmCopySource(drive: Drive, source: CopySource, choice: VideoChoice, signal: AbortSignal) {
  if (source.unread && choice !== 'none') throw source.unread
  const current = await readCopySource(drive, source.file, signal, source, source.keys)
  if (current.unread && choice !== 'none') throw current.unread
  const revision = ({ breakdown, video }: CopySource) =>
    JSON.stringify([breakdown, choice !== 'none' && video && [recording(video), video.ownedByMe]])
  if (revision(source) !== revision(current)) throw new CopySourceChanged(current)
  const denied = current.breakdown.video?.kind === 'drive' && restriction(current, choice)
  if (denied) throw new DriveError(denied)
  return current
}

/** What a copy is made from. Everything else about the source can change without making it another copy. */
export const copyRevision = ({ breakdown, video }: CopySource, choice: VideoChoice) => checksum(new Blob([JSON.stringify([
  breakdown, choice, choice === 'reuse' && [video?.id, video?.resourceKey], choice === 'copy' && video && recording(video)])]))

/** The record for a copy that the user asks for now. */
export async function copyWork(target: ConnectedWorkspace, source: CopySource, choice: VideoChoice): Promise<CopyWork> {
  const { file, breakdown, keys } = source
  const at = Date.now()
  return {
    kind: 'copy', account: target.account.permissionId, of: file.id, going: true, at, made: at, ids: {}, choice, agreed: await copyRevision(source, choice),
    source: { id: file.id, resourceKey: file.resourceKey }, linked: keys && videoReference(breakdown, keys),
  }
}

/** The copy that `work` stands for. Every try gives the same content, so a retry sends the same document. */
function copyOf(source: Breakdown, { ids, made }: CopyWork): Breakdown {
  const copy = copyContent(source, { title: breakdownTitle(source.title) + ' (copy)' })
  const idFor = (id: string) => ids[id] ??= newId()
  return {
    ...copy, id: idFor(source.id), createdAt: made, updatedAt: made,
    patterns: source.patterns.map(segment => ({ ...segment, id: idFor(segment.id) })),
  }
}

/**
 * Settle an earlier try before any new write. Returns its document if that is the finished copy. A document that
 * reached Drive unnoticed is either exactly the requested copy, or it is named to the user. It is never quietly
 * followed by another. What `work` still has afterwards can be used again.
 */
async function settle(drive: Drive, work: CopyWork, current: CopySource, signal: AbortSignal, keep: () => Promise<unknown>) {
  const revision = await copyRevision(current, work.choice)
  const [document, video] = [await outcomeOf(drive, work.document, signal, holdsDocument(drive, signal)), await outcomeOf(drive, work.video, signal)]
  const shared = [document, video].some(({ file }) => file && file.shared !== false)
  const same = work.revision === revision
  const usable = video.state === 'unclaimed' || video.state === 'sent'
  if (same && !shared && document.state === 'sent' && usable) return { document: document.file, video: video.file }
  /** The next copy is a separate one, with IDs of its own. */
  const startOver = () => Object.assign(work, { ids: {}, made: Date.now(), document: undefined, video: undefined })
  if (document.file) {
    const problem = video.state === 'changed' ? 'was changed' : video.file && video.file.shared !== false ? 'is now shared' : !usable && 'is missing'
    const forget = () => { startOver(); return keep() }
    throw new EarlierFileFound(document.file, forget, document.state === 'changed', problem ? ' Its Video ' + problem + '.' : '')
  }
  // Another version than the user agreed to, such as when the app goes on with it later.
  if (work.agreed !== revision) throw new CopySourceChanged(current)
  // One that never arrived is asked for again, unless the document already pointed to it.
  if (!same || document.state === 'trashed' || video.state === 'trashed' || (video.state === 'missing' && work.document)) startOver()
  work.revision = revision
}

/** Copy a Drive Breakdown to this account's own Drive, or go on with that. `keep` stores `work`, which changes with each step. */
export async function copyToDrive(
  workspace: ConnectedWorkspace, source: CopySource, work: CopyWork, keep: () => Promise<unknown>,
  signal: AbortSignal, report: (message: string) => void,
) {
  signal = untilAny(workspace.signal, signal)
  signal.throwIfAborted()
  const { drive, videos, breakdowns } = workspace
  const { choice } = work
  report('Checking access…')
  const current = await confirmCopySource(drive, source, choice, signal)
  const denied = restriction(current, 'drive')
  if (denied) throw new DriveError(denied)
  const original = current.video
  const elsewhere = (file: DriveFile | undefined, folder: DriveFile) => !!file && !file.parents?.includes(folder.id)
  const earlier = await settle(drive, work, current, signal, keep)
  const copy = copyOf(current.breakdown, work)
  if (earlier) {
    return { ...await openDocument(drive, earlier.document, signal), elsewhere: elsewhere(earlier.document, breakdowns), videoElsewhere: elsewhere(earlier.video, videos) }
  }
  await keep()
  await checkDestination(workspace, copy, signal)

  let copied: DriveFile | undefined
  try {
    let { video } = copy
    if (video?.kind === 'drive') {
      if (choice === 'copy') {
        report('Copying Video in Drive…')
        // Never match an existing file by checksum, as uploads do: it could be the source itself.
        copied = await createOnce({
          drive, claim: work.video, hash: original!.sha256Checksum!,
          keep(claim) { work.video = claim; return keep() },
          forget() { work.video = undefined; return keep() },
          before: () => checkFolder(drive, videos, signal),
          create: id => drive.copy(original!, { id, name: original!.name, parent: videos.id }, signal),
        }, signal)
        video = { kind: 'drive', id: copied.id, resourceKey: copied.resourceKey }
      } else video = choice === 'reuse' ? { ...video, resourceKey: original!.resourceKey } : null
    }
    signal.throwIfAborted()
    report('Saving Breakdown…')
    const breakdown = { ...copy, video }
    const { data, hash, sameAs, name } = await documentFile(breakdown)
    const file = await createOnce({
      drive, claim: work.document, hash, holds: holdsDocument(drive, signal),
      keep(claim) { work.document = claim; return keep() },
      forget() { work.document = undefined; return keep() },
      before: () => checkFolder(drive, breakdowns, signal),
      create: id => drive.upload({ id, create: { name, parent: breakdowns.id }, data }, signal),
    }, signal)
    return { file, breakdown, sameAs, older: undefined, elsewhere: elsewhere(file, breakdowns), videoElsewhere: elsewhere(copied, videos) }
  } catch (cause) {
    if (!copied || cause instanceof EarlierFileFound) throw cause
    throw new CopyIncomplete(cause, elsewhere(copied, videos))
  }
}

/** Only the Video arrived. `cause` is why the document didn't. */
export class CopyIncomplete extends DriveError {
  constructor(cause: unknown, videoElsewhere: boolean) {
    super((cause instanceof DriveError ? cause.message : 'Breakdown not confirmed.') + ' The Video copy finished and is in '
      + (videoElsewhere ? 'another folder in your Drive' : 'your Videos folder') + '. Retry to use it.', { cause })
  }
}
