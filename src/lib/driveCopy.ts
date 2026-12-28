import { DriveError, type ConnectedWorkspace, type Drive, type DriveFile } from './drive'
import { AccessLost } from './driveResponse'
import {
  checkDestination, checkPrivate, confirmed, CreatedFileShared, documentFile, openDocument, saveEdits,
} from './driveDocuments'
import type { DraftCopy } from './driveDraft'
import { checkFolder } from './driveFolders'
import { videoReference, type VideoKeys } from './driveLibrary'
import { MissingFile, TrashedFile } from './fileTransfers'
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

/** The unfinished copy's document is in Drive. The caller decides whether to make another. */
export class EarlierCopyFound extends DriveError {
  constructor(readonly file: DriveFile, readonly inLibrary: boolean, video: string) {
    super('An earlier copy did reach your Drive as “' + file.name + '”' + (inLibrary ? '.' : ', in another folder.')
      + (file.shared === false ? '' : ' It is now shared.') + video
      + (inLibrary ? ' Open it from Breakdowns' : ' Find it in Drive') + ', or save again for another copy.')
  }
}

type RequestedFile = { id: string; hash: string }
interface Unfinished {
  /** The source, recording and choice this copy was started for. */
  revision: string
  copy: Breakdown
  /** Files this copy asked Drive to create. Their IDs are kept before each request is sent. */
  video?: RequestedFile
  document?: RequestedFile & { breakdown: Breakdown }
}

// One unfinished copy per account and source document. This record alone decides
// what a retry reuses. It survives failures, cancellation and reconnecting.
// Confirming the copy, or telling the user what became of it, ends it.
const unfinished = new Map<string, Unfinished>()

/** Compare a file with what this copy created. Expired or uncertain access is an error, and the record stays. */
async function find(drive: Drive, created: RequestedFile | undefined, signal: AbortSignal) {
  if (!created) return { state: 'none' } as const
  try {
    const file = await drive.metadata({ id: created.id }, signal)
    // Drive can take a while to compute one. That says nothing about the content.
    if (!file.sha256Checksum) throw new DriveError('Drive cannot confirm “' + file.name + '” yet. Try again later.')
    const state = file.sha256Checksum !== created.hash ? 'changed' : file.shared !== false ? 'shared' : 'intact'
    return { state, file: { ...file } } as const
  } catch (cause) {
    if (cause instanceof MissingFile) return { state: 'missing' } as const
    if (cause instanceof TrashedFile) return { state: 'trashed' } as const
    throw cause
  }
}

/**
 * Settle an unfinished copy before any new write. Returns what a retry can build on,
 * or nothing to start over. A document that reached Drive unnoticed is either exactly
 * the requested copy, or it is named to the user. It is never quietly followed by another.
 */
async function resume(workspace: ConnectedWorkspace, slot: string, revision: string, signal: AbortSignal) {
  const { drive, breakdowns } = workspace
  const entry = unfinished.get(slot)
  if (!entry) return
  const [document, video] = [await find(drive, entry.document, signal), await find(drive, entry.video, signal)]
  const current = entry.revision === revision
  const usable = video.state === 'none' || video.state === 'intact'
  const inLibrary = !!document.file?.parents?.includes(breakdowns.id)
  if (current && usable && inLibrary && document.state === 'intact') {
    return { entry, video: video.file, document: document.file }
  }
  const altered = video.state === 'changed' || video.state === 'shared' ? video : undefined
  if (document.file) {
    unfinished.delete(slot)
    throw new EarlierCopyFound(document.file, inLibrary, altered ? ' Its video ' + (altered.state === 'shared' ? 'is now shared.' : 'has changed.')
      : usable ? '' : ' Its video is missing.')
  }
  // Without its document, a copied video that is still as Drive made it can be used.
  // One that never arrived is asked for again, unless the document already pointed to it.
  if (current && document.state !== 'trashed' && (usable || (video.state === 'missing' && !entry.document))) {
    return { entry, video: video.file }
  }
  unfinished.delete(slot)
  if (current && altered) {
    throw new DriveError('The video copy “' + altered.file.name + '” in your Drive ' + (altered.state === 'shared' ? 'is now shared.' : 'has changed.')
      + ' It was kept. Save again to make a new copy.')
  }
}

/** Create one file of a copy, under an ID that is recorded before Drive is asked. */
async function create(drive: Drive, created: RequestedFile, folder: DriveFile, signal: AbortSignal, request: () => Promise<DriveFile>) {
  await checkFolder(drive, folder, signal)
  signal.throwIfAborted()
  return checkPrivate(confirmed(await request(), created.id, created.hash))
}

export async function copyToDrive(
  workspace: ConnectedWorkspace, source: CopySource, choice: VideoChoice,
  signal: AbortSignal, report: (message: string) => void,
) {
  signal = AbortSignal.any([workspace.signal, signal])
  signal.throwIfAborted()
  const { drive, account, videos, breakdowns } = workspace
  report('Checking access…')
  const current = await confirmCopySource(drive, source, choice, signal)
  const denied = restriction(current, 'drive')
  if (denied) throw new DriveError(denied)
  const original = current.video
  const slot = JSON.stringify([account.permissionId, source.file.id])
  const revision = JSON.stringify([current.breakdown, choice,
    choice === 'reuse' && [original?.id, original?.resourceKey], choice === 'copy' && original && recording(original)])
  const earlier = await resume(workspace, slot, revision, signal)
  const entry: Unfinished = earlier?.entry
    ?? { revision, copy: copyContent(current.breakdown, { title: breakdownTitle(current.breakdown.title) + ' (copy)' }) }
  // A copied video the user moved stays where it is. Only the messages change.
  const videoElsewhere = !!earlier?.video && !earlier.video.parents?.includes(videos.id)
  if (earlier?.document) {
    unfinished.delete(slot)
    return { file: earlier.document, breakdown: entry.document!.breakdown, videoElsewhere }
  }
  unfinished.set(slot, entry)
  await checkDestination(workspace, entry.copy, signal)

  let copied = false
  try {
    let video = entry.copy.video
    if (video?.kind === 'drive') {
      if (choice === 'copy') {
        report('Copying video in Drive…')
        // Never match an existing file by checksum, as uploads do: it could be the source itself.
        const created = entry.video ??= { id: await drive.reserve(signal), hash: original!.sha256Checksum! }
        const file = earlier?.video ?? await create(drive, created, videos, signal, () =>
          drive.copy(original!, { id: created.id, name: original!.name, parent: videos.id }, signal))
        copied = true
        video = { kind: 'drive', id: file.id, resourceKey: file.resourceKey }
      } else video = choice === 'reuse' ? { ...video, resourceKey: original!.resourceKey } : null
    }
    signal.throwIfAborted()
    report('Saving Breakdown…')
    const breakdown = { ...entry.copy, video }
    const { data, hash, name } = await documentFile(breakdown)
    const created = entry.document = { id: entry.document?.id ?? await drive.reserve(signal), hash, breakdown }
    const file = await create(drive, created, breakdowns, signal, () =>
      drive.upload({ id: created.id, create: { name, parent: breakdowns.id }, data }, signal))
    unfinished.delete(slot)
    return { file, breakdown, videoElsewhere }
  } catch (cause) {
    if (cause instanceof CreatedFileShared) {
      unfinished.delete(slot)
      throw cause
    }
    if (!copied) throw cause
    throw new DriveError((cause instanceof DriveError ? cause.message : 'Breakdown not confirmed.')
      + ' The video copy finished and is in ' + (videoElsewhere ? 'another folder in your Drive' : 'your Videos folder') + '. Retry to use it.')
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
  function abandon(file: DriveFile): never {
    record(undefined)
    throw new EarlierCopyFound({ ...file }, !!file.parents?.includes(breakdowns.id), '')
  }

  let landed: DriveFile | undefined
  if (earlier) {
    try {
      landed = await drive.metadata({ id: earlier.id }, signal)
      if (!landed.sha256Checksum) throw new DriveError('Drive cannot confirm “' + landed.name + '” yet. Try again later.')
    } catch (cause) {
      // Missing: ask for the same ID again, which cannot overwrite a file. Trashed: start over.
      if (cause instanceof TrashedFile) earlier = undefined
      else if (!(cause instanceof MissingFile)) throw cause
    }
  }
  if (landed && earlier && (landed.shared !== false || !earlier.hashes.includes(landed.sha256Checksum!))) abandon(landed)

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
    : confirmed(await drive.upload({ id, create: { name, parent: breakdowns.id }, data }, signal), id, hash)
  try {
    return { file: checkPrivate(file), breakdown }
  } catch (cause) {
    record(undefined)
    throw cause
  }
}
