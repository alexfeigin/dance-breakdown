import type { ConnectedWorkspace, Drive, DriveFile } from './drive'
import { AccessLost, DriveError } from './driveErrors'
import { checksum, documentFile, openDocument, saveEdits } from './driveDocuments'
import { createClaimed, createOnce, EarlierFileFound, outcomeOf } from './driveOnce'
import { checkDestination } from './driveSave'
import { loadWork, type CopyWork } from './workStore'
import type { DraftCopy } from './driveDraft'
import { checkFolder } from './driveFolders'
import { videoReference, type VideoKeys } from './driveLibrary'
import { newId } from './ids'
import { conflictTitle } from './localRecords'
import { copyContent } from './seed'
import type { PlayingVideo } from './driveVideo'
import type { Breakdown, DriveReference } from './types'
import { exceedsVideoLimit, videoLimitLabel } from './videoSize'
import { breakdownTitle } from './wording'

/** What happens to a linked Drive Video. The user picks one, and a failure never falls back to another. */
export type VideoChoice = 'reuse' | 'copy' | 'download' | 'none'

/** A Breakdown and its Video, checked separately because their Drive rights can differ. */
export interface CopySource {
  file: DriveFile
  breakdown: Breakdown
  video?: DriveFile
  /** Why the linked Video could not be read. */
  problem?: string
  /** Where the Video's key was looked for, so later reads look there too. */
  keys?: VideoKeys
}

export async function readCopySource(
  drive: Drive, ref: DriveReference, signal: AbortSignal, cached?: { file: DriveFile; breakdown: Breakdown }, keys?: VideoKeys,
): Promise<CopySource> {
  const { file, breakdown } = await openDocument(drive, ref, signal, cached)
  const source = { file: { ...file }, breakdown, keys }
  const linked = videoReference(breakdown, keys ?? { picked: [] })
  if (!linked) return source
  try {
    return { ...source, video: { ...await drive.metadata(linked, signal) } }
  } catch (cause) {
    signal.throwIfAborted()
    return { ...source, problem: cause instanceof AccessLost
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
  const current = await readCopySource(drive, source.file, signal, source, source.keys)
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

/** The record for a copy that the user asks for now. It goes on with an earlier try, as far as that was for the same. */
export async function copyWork(target: ConnectedWorkspace, source: CopySource, choice: VideoChoice): Promise<CopyWork> {
  const { file, breakdown, keys } = source
  const which = { kind: 'copy', account: target.account.permissionId, of: file.id } as const
  const earlier = await loadWork(which)
  return {
    at: Date.now(), ids: {}, ...earlier, ...which, going: true, choice, agreed: await copyRevision(source, choice),
    source: { id: file.id, resourceKey: file.resourceKey }, linked: keys && videoReference(breakdown, keys),
  }
}

/** The copy that `work` stands for. Every try gives the same content, so a retry sends the same document. */
function copyOf(source: Breakdown, { ids, at }: CopyWork): Breakdown {
  const copy = copyContent(source, { title: breakdownTitle(source.title) + ' (copy)' })
  const idFor = (id: string) => ids[id] ??= newId()
  return {
    ...copy, id: idFor(source.id), createdAt: at, updatedAt: at,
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
  const [document, video] = [await outcomeOf(drive, work.document, signal), await outcomeOf(drive, work.video, signal)]
  const shared = [document, video].some(({ file }) => file && file.shared !== false)
  const same = work.revision === revision
  const usable = video.state === 'unclaimed' || video.state === 'sent'
  if (same && !shared && document.state === 'sent' && usable) return { document: document.file, video: video.file }
  /** The next copy is a separate one, with IDs of its own. */
  const startOver = () => Object.assign(work, { ids: {}, at: Date.now(), document: undefined, video: undefined })
  if (document.file) {
    startOver()
    await keep()
    const problem = video.state === 'changed' ? 'was changed' : video.file && video.file.shared !== false ? 'is now shared' : !usable && 'is missing'
    throw new EarlierFileFound(document.file, document.state === 'changed', problem ? ' Its Video ' + problem + '.' : '')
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
  signal = AbortSignal.any([workspace.signal, signal])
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
    const { breakdown } = await openDocument(drive, earlier.document, signal)
    return { file: earlier.document, breakdown, elsewhere: elsewhere(earlier.document, breakdowns), videoElsewhere: elsewhere(earlier.video, videos) }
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
          before: () => checkFolder(drive, videos, signal),
          create: id => drive.copy(original!, { id, name: original!.name, parent: videos.id }, signal),
        }, signal)
        video = { kind: 'drive', id: copied.id, resourceKey: copied.resourceKey }
      } else video = choice === 'reuse' ? { ...video, resourceKey: original!.resourceKey } : null
    }
    signal.throwIfAborted()
    report('Saving Breakdown…')
    const breakdown = { ...copy, video }
    const { data, hash, name } = await documentFile(breakdown)
    const file = await createOnce({
      drive, claim: work.document, hash,
      keep(claim) { work.document = claim; return keep() },
      before: () => checkFolder(drive, breakdowns, signal),
      create: id => drive.upload({ id, create: { name, parent: breakdowns.id }, data }, signal),
    }, signal)
    return { file, breakdown, elsewhere: elsewhere(file, breakdowns), videoElsewhere: elsewhere(copied, videos) }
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

/**
 * Save a draft as its own private document, beside the one it was made from. The
 * Video Reference stays as it is, even if the recording is unavailable. `earlier`
 * is an attempt that wasn't confirmed: it is finished or updated, never repeated.
 * `record` stores the attempt with the draft, before Drive is asked to write.
 */
export async function copyDraft(
  { drive, breakdowns, signal: grant }: Pick<ConnectedWorkspace, 'drive' | 'breakdowns' | 'signal'>,
  original: DriveReference, draft: Breakdown, earlier: DraftCopy | undefined,
  signal: AbortSignal, record: (copy: DraftCopy | undefined) => void,
) {
  signal = AbortSignal.any([grant, signal])
  const denied = restriction({ file: await drive.metadata(original, signal), breakdown: draft }, 'drive')
  if (denied) throw new DriveError(denied)

  /** The earlier document is no longer this draft's private copy. Leave it, and let the next try make a new one. */
  function abandon(file: DriveFile, changed = false): never {
    record(undefined)
    throw new EarlierFileFound({ ...file }, changed)
  }

  const outcome = await outcomeOf(drive, earlier, signal)
  if (outcome.state === 'trashed') earlier = undefined
  const landed = outcome.file
  if (landed && (landed.shared !== false || outcome.state === 'changed')) abandon(landed, outcome.state === 'changed')

  const ids = { ...earlier?.ids }
  for (const { id } of [draft, ...draft.patterns]) if (!Object.hasOwn(ids, id)) ids[id] = newId()
  const breakdown: Breakdown = {
    ...draft, id: ids[draft.id], title: conflictTitle(draft.title),
    patterns: draft.patterns.map(segment => ({ ...segment, id: ids[segment.id] })),
  }
  const { data, hash, name } = await documentFile(breakdown)
  if (landed?.sha256Checksum === hash) return { file: landed, breakdown }
  await checkFolder(drive, breakdowns, signal)
  const id = earlier?.id ?? await drive.reserve(signal)
  signal.throwIfAborted()
  record({ id, hashes: [...earlier?.hashes ?? [], hash], ids })
  const file = landed ? await saveEdits(drive, landed, breakdown, signal, landed.sha256Checksum, (_, current) => {
    // It can be shared after the first check. Newer private edits must not follow.
    if (current.shared !== false) abandon(current)
  })
    : await createClaimed(drive, { id, hashes: [hash] }, hash, signal, () => drive.upload({ id, create: { name, parent: breakdowns.id }, data }, signal))
  if (file.shared !== false) abandon(file)
  return { file, breakdown }
}
