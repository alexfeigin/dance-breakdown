import { checkVideoSize } from '../video/videoSize'
import { children, type ConnectedWorkspace, type DriveFile } from './drive'
import { checksum, documentFile, saveEdits } from './driveDocuments'
import { DriveError } from './driveErrors'
import { checkFolder, confirmDestination, openDestination, type Destination } from './driveFolders'
import { confirmed, createOnce, EarlierFileFound, outcomeOf } from './driveOnce'
import { exclusively } from '../locks'
import { drivePrefix } from '../storageKeys'
import { withoutFolder } from '../breakdown/transfer'
import type { Breakdown } from '../breakdown/types'
import { loadWork, videoClaim, type SaveWork } from './workStore'
import { clone } from '../clone'
import { untilAny } from '../signals'

/*
 * What a Local Breakdown needs to get to Drive: its Video, its folders and its document, each created once.
 */

type Report = (message: string) => void

/** Fail on unusable annotations or destination before creating or copying a Video. */
export async function checkDestination(workspace: ConnectedWorkspace, breakdown: Breakdown, signal: AbortSignal, folder = workspace.breakdowns) {
  await documentFile({ ...breakdown, video: null })
  await checkFolder(workspace.drive, folder, signal)
}

/** Put a Video in the Videos folder, unless the same recording is there already. */
export async function uploadVideo(workspace: ConnectedWorkspace, file: File, signal: AbortSignal, report: Report): Promise<DriveFile> {
  checkVideoSize(file.size)
  if (!file.size) throw new DriveError('Empty video file. Re-open your Video and retry.')
  report('Checking Video…')
  const hash = await checksum(file)
  signal.throwIfAborted()
  const { drive, videos, account } = workspace
  const { key, load, keep } = videoClaim(account.permissionId, videos.id, hash)
  return exclusively(drivePrefix + key, signal, async () => {
    const existing = (await children(drive, videos.id, signal)).find(item =>
      item.ownedByMe && item.sha256Checksum === hash && item.capabilities?.canDownload)
    if (existing) return confirmed(await drive.metadata(existing, signal), existing.id, hash)
    let claim = await load()
    if (claim?.done) {
      // Right after an upload the folder's listing can still miss it. Later the user may have done anything with it.
      const { state, file: sent } = await outcomeOf(drive, claim, signal)
      if (state === 'sent' && sent.shared === false) return sent
      claim = undefined
    }
    report('Uploading Video · 0%')
    const uploaded = await createOnce({
      drive, claim, keep, hash,
      before: () => checkFolder(drive, videos, signal),
      create: id => drive.upload({ id, create: { name: file.name, parent: videos.id }, data: file }, signal,
        bytes => report('Uploading Video · ' + Math.floor(100 * bytes / file.size) + '%')),
    }, signal)
    // Without this, the claim from before the upload still finds it.
    await keep({ id: uploaded.id, hashes: [hash], done: true }).catch(() => {})
    return uploaded
  })
}

/** The record for a save that the user asks for now. It goes on with the document of an earlier try. */
export async function saveWork({ account }: ConnectedWorkspace, { id, title }: Breakdown, destination: Destination, file?: File): Promise<SaveWork> {
  const which = { kind: 'save', account: account.permissionId, of: id } as const
  const earlier = await loadWork(which)
  return {
    ...which, going: true, at: Date.now(), title, destination,
    file: file && { name: file.name, size: file.size, lastModified: file.lastModified },
    document: earlier?.document, sentTitle: earlier?.sentTitle,
  }
}

/** The recording is needed again, and this browser doesn't have it any more. */
export class VideoNeeded extends DriveError {
  constructor(why = '') { super(why + 'Re-open your Video in the editor, then save again.') }
}

/**
 * Save a Local Breakdown to the destination in `work`, or go on with that. `current` is the Breakdown as it is
 * now: it can be edited while its Video is uploading. `keep` stores `work`, which changes with each step.
 * Folders are created last, so a failed upload leaves none behind.
 */
export async function saveLocal(
  workspace: ConnectedWorkspace, work: SaveWork, current: () => Breakdown, file: File | undefined,
  keep: () => Promise<unknown>, signal: AbortSignal, report: Report,
) {
  signal = untilAny(workspace.signal, signal)
  signal.throwIfAborted()
  const { drive } = workspace
  const localVideo = ({ video }: Breakdown) => video?.kind === 'local' ? video.fileName : undefined
  const fileName = work.file?.name
  /** The user agreed to a save with this Video, or with none. */
  function checkVideo(breakdown: Breakdown) {
    if (localVideo(breakdown) !== fileName) throw new DriveError('Its Video was changed since the save began. Save again.')
  }
  checkVideo(current())
  if (fileName !== undefined && !await stillThere()) {
    if (!file || file.name !== fileName) throw new VideoNeeded(work.video && 'Its Video in Drive was changed or deleted since it was sent. ')
    // Check annotations and the document destination before uploading any bytes.
    const { found } = await confirmDestination(workspace, work.destination, signal)
    await checkDestination(workspace, current(), signal, found.at(-1))
    const { id, resourceKey, sha256Checksum } = await uploadVideo(workspace, file, signal, report)
    work.video = { id, resourceKey, hash: sha256Checksum! }
    await keep()
  }
  /** Whether an earlier try got this very recording to Drive. */
  async function stillThere() {
    return !!work.video && (await outcomeOf(drive, { ...work.video, hashes: [work.video.hash] }, signal)).state === 'sent'
  }

  /** That document isn't this Breakdown's any more, so the next try makes another. */
  function end() {
    work.document = undefined
    return keep()
  }

  signal.throwIfAborted()
  report('Saving Breakdown…')
  /** Exactly what is sent, as it is on this browser. */
  const saved = clone(current())
  checkVideo(saved)
  const breakdown = withoutFolder(saved)
  if (work.video && fileName !== undefined) breakdown.video = { kind: 'drive', id: work.video.id, resourceKey: work.video.resourceKey }
  const { data, hash, name } = await documentFile(breakdown)
  const before = work.sentTitle
  let folders: DriveFile[] | undefined
  let document = await createOnce({
    drive, claim: work.document, hash,
    async keep(claim) {
      Object.assign(work, { document: claim, sentTitle: saved.title })
      await keep()
    },
    async before() {
      folders = await openDestination(workspace, work.destination, signal)
      await checkFolder(drive, folders.at(-1)!, signal)
    },
    create: id => drive.upload({ id, create: { name, parent: folders!.at(-1)!.id }, data }, signal),
  }, signal)
  if (document.sha256Checksum !== hash) {
    // An earlier try arrived, and the Breakdown was edited here since. It goes on as the same file.
    work.document!.hashes.push(hash)
    work.sentTitle = saved.title
    await keep()
    let shared: DriveFile | undefined
    document = await saveEdits(drive, document, breakdown, signal, document.sha256Checksum, (_, now) => {
      // It can be shared after the first check. Newer private edits must not follow.
      if (now.shared === false) return
      shared = now
      throw new EarlierFileFound({ ...now })
    }, before).catch(async cause => {
      if (shared) await end()
      throw cause
    })
    if (document.shared !== false) {
      await end()
      throw new EarlierFileFound({ ...document })
    }
  }
  folders ??= await confirmDestination(workspace, work.destination, signal).then(({ found }) => found, () => [])
  // An earlier try can have used another folder, or the user moved it since.
  return { file: document, breakdown, saved, folders: document.parents?.includes(folders.at(-1)?.id ?? '') ? folders : [] }
}
