import { checkVideoSize } from './videoSize'
import { children, DriveError, folderType, type DriveFile, type Drive, type ConnectedWorkspace } from './drive'
import { AccessLost } from './driveResponse'
import { MissingFile, TrashedFile } from './fileTransfers'
import { exportBreakdown, normalizeBpm, SCHEMA_VERSION } from './transfer'
import type { Breakdown, DriveReference, VideoRef } from './types'
import { canonicalYouTubeUrl, parseYouTube } from './youtube'

const damaged = () => new DriveError('Damaged or unsupported Breakdown. Check the original file in Drive.')
const identifier = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)

function validVideo(video: VideoRef | null) {
  if (video === null) return true
  if (video?.kind === 'drive') return identifier(video.id) && (video.resourceKey === undefined || identifier(video.resourceKey))
  if (video?.kind !== 'youtube' || typeof video.url !== 'string') return false
  const parsed = parseYouTube(video.url)
  return parsed && parsed.videoId === video.videoId && canonicalYouTubeUrl(parsed) === video.url
}

// Local import intentionally regenerates IDs and normalizes annotations. Drive must
// round-trip them exactly, or refuse to edit the document.
export function readDocument(text: string): Breakdown {
  let envelope
  try { envelope = JSON.parse(text) } catch { throw damaged() }
  if (envelope?.app !== 'wcs-sequence-planner' || envelope.kind !== 'plan'
    || envelope.schemaVersion !== SCHEMA_VERSION || !Array.isArray(envelope.plans)
    || envelope.plans.length !== 1) throw damaged()
  const plan: Breakdown = envelope.plans[0]
  if (!identifier(plan?.id) || typeof plan.title !== 'string'
    || typeof plan.description !== 'string' || typeof plan.song !== 'string'
    || (plan.slug !== null && typeof plan.slug !== 'string') || normalizeBpm(plan.bpm) !== plan.bpm
    || !Number.isFinite(plan.createdAt) || !Number.isFinite(plan.updatedAt)
    || !Number.isFinite(new Date(plan.updatedAt).getTime())
    || !validVideo(plan.video) || !Array.isArray(plan.patterns)) throw damaged()
  const ids = new Set<string>()
  for (const p of plan.patterns) {
    if (!identifier(p?.id) || ids.has(p.id)
      || ![p.title, p.notes, p.leaders, p.followers].every(value => typeof value === 'string')
      || (p.timestamp !== null && (!Number.isFinite(p.timestamp) || p.timestamp < 0))) throw damaged()
    ids.add(p.id)
  }
  return plan
}

function documentData(plan: Breakdown) {
  const text = JSON.stringify({ ...exportBreakdown(plan), exportedAt: new Date(plan.updatedAt).toISOString() })
  readDocument(text)
  return new Blob([text], { type: 'application/json' })
}

export async function openDocument(
  drive: Drive, ref: DriveReference, signal: AbortSignal, cached?: { file: DriveFile; plan: Breakdown },
) {
  if (!identifier(ref.id)) throw damaged()
  const file = await drive.metadata(ref, signal)
  if (!file.capabilities?.canDownload) throw new AccessLost('Download denied. Ask the owner for access.')
  // Check current rights even on a cache hit. Only reuse identical content.
  if (cached && cached.file.id === file.id && file.sha256Checksum && file.sha256Checksum === cached.file.sha256Checksum) {
    return { file, plan: cached.plan }
  }
  const data = await drive.download(file, signal)
  return { file, plan: readDocument(await data.text()) }
}

type Report = (message: string) => void
function progress(label: string, size: number, report: Report) {
  return (bytes: number) => report(label + (size ? Math.floor(100 * bytes / size) + '%' : bytes + ' bytes'))
}

async function checksum(data: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await data.arrayBuffer())
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

function confirmed(file: DriveFile, id: string, hash: string) {
  if (file.id !== id || file.trashed || file.sha256Checksum !== hash) {
    throw new DriveError('Could not confirm this revision. Check Drive before retrying.')
  }
  return file
}

export class RevisionChanged extends DriveError {
  constructor(readonly currentHash?: string) {
    super('Breakdown changed in Drive. Reopen it before trying again.')
  }
}
export class EditingDenied extends DriveError {}

export async function saveEdits(
  drive: Drive, ref: DriveReference, plan: Breakdown, signal: AbortSignal,
  expectedHash?: string, beforeUpload?: (hash: string) => void,
) {
  const data = documentData(plan)
  const hash = await checksum(data)
  const current = await drive.metadata(ref, signal)
  if (!current.capabilities?.canDownload) throw new AccessLost('Download denied. Ask the owner for access.')
  if (!current.capabilities.canEdit) throw new EditingDenied('Editing denied. Check your Drive access.')
  if (expectedHash && current.sha256Checksum !== expectedHash) {
    throw new RevisionChanged(current.sha256Checksum)
  }
  signal.throwIfAborted()
  beforeUpload?.(hash)
  const file = await drive.upload({ id: ref.id, resourceKey: ref.resourceKey, data }, signal)
  return confirmed(file, ref.id, hash)
}

async function checkFolder(drive: Drive, folder: DriveFile, signal: AbortSignal) {
  const current = await drive.metadata(folder, signal)
  if (current.mimeType !== folderType || !current.ownedByMe || current.shared !== false) {
    throw new DriveError('Choose a private, owned Drive workspace before saving. Check folder sharing in Drive.')
  }
}

// Keep generated IDs across cancelled requests and lost acknowledgements. Retrying
// a create with the same ID cannot overwrite an existing file, even after a 404.
const reservations = new Map<string, DriveReference>()

// A confirmed trash ends retries for that generated ID. An uncertain result
// keeps the reservation so a retry cannot silently create another file.
export function forgetTrashedFile(id: string) {
  for (const [key, reservation] of reservations) {
    if (reservation.id === id) reservations.delete(key)
  }
}

/** Whether this page still counts on a file it created. Moving it to trash in the app ends that. */
export function isReserved(id: string) {
  return [...reservations.values()].some(reservation => reservation.id === id)
}

/** A created file was found shared. Its reservation ends, so an informed retry makes a new private file. */
export class CreatedFileShared extends DriveError {}

async function createOnce(
  drive: Drive, key: string, hash: string, signal: AbortSignal, create: (id: string) => Promise<DriveFile>,
  onReserved?: (id: string) => void,
) {
  function isPrivate(file: DriveFile) {
    if (file.shared === false) return file
    reservations.delete(key)
    throw new CreatedFileShared('“' + file.name + '” is in your Drive but is now shared. Check who can see it there, or save again for a new private file.')
  }
  let reserved = reservations.get(key)
  if (reserved) {
    try {
      return isPrivate(confirmed(await drive.metadata(reserved, signal), reserved.id, hash))
    } catch (error) {
      // A retry after the user trashed the file asks for a new one.
      if (error instanceof TrashedFile) reserved = undefined
      else if (!(error instanceof MissingFile)) throw error
    }
  }
  if (!reserved) {
    reserved = { id: await drive.reserve(signal) }
    reservations.set(key, reserved)
  }
  onReserved?.(reserved.id)
  const result = await create(reserved.id)
  confirmed(result, reserved.id, hash)
  reserved.resourceKey = result.resourceKey
  return isPrivate(result)
}

function createPrivate(
  workspace: ConnectedWorkspace, folder: DriveFile, name: string, data: Blob,
  hash: string, signal: AbortSignal, report?: Report, onReserved?: (id: string) => void,
) {
  const { drive, account } = workspace
  const key = JSON.stringify([account.permissionId, folder.id, hash])
  return createOnce(drive, key, hash, signal, async id => {
    await checkFolder(drive, folder, signal)
    signal.throwIfAborted()
    return drive.upload({ id, create: { name, parent: folder.id }, data }, signal,
      report && progress('Uploading video · ', data.size, report))
  }, onReserved)
}

/**
 * Duplicate a recording inside Drive for one new document. Never matches an
 * existing file by checksum: that could hand back the source itself. Retries for
 * the same document continue with the same reserved file.
 */
export function copyVideo(workspace: ConnectedWorkspace, source: DriveFile, documentId: string, signal: AbortSignal) {
  const { drive, account, videos } = workspace
  const hash = source.sha256Checksum
  if (!hash) throw new DriveError('Drive cannot confirm this video yet. Try again later.')
  const key = JSON.stringify([account.permissionId, videos.id, documentId, source.id, hash])
  return createOnce(drive, key, hash, signal, async id => {
    await checkFolder(drive, videos, signal)
    signal.throwIfAborted()
    return drive.copy(source, { id, name: source.name, parent: videos.id }, signal)
  })
}

/** Create a private document. The same Breakdown produces the same bytes, so a retry cannot create a second file. */
export async function createDocument(
  workspace: ConnectedWorkspace, plan: Breakdown, signal: AbortSignal, onReserved?: (id: string, hash: string) => void,
) {
  const data = documentData(plan)
  const hash = await checksum(data)
  const name = (plan.title || 'Untitled') + '.breakdown'
  return { file: await createPrivate(workspace, workspace.breakdowns, name, data, hash, signal, undefined,
    id => onReserved?.(id, hash)), plan }
}

/** Fail on unusable annotations or destination before creating or copying a video. */
export async function checkDestination(workspace: ConnectedWorkspace, plan: Breakdown, signal: AbortSignal) {
  documentData({ ...plan, video: null })
  await checkFolder(workspace.drive, workspace.breakdowns, signal)
}

export async function uploadVideo(workspace: ConnectedWorkspace, file: File, signal: AbortSignal, report: Report) {
  checkVideoSize(file.size)
  if (!file.size) throw new DriveError('Empty video file. Re-open your video and retry.')
  report('Checking video…')
  const hash = await checksum(file)
  signal.throwIfAborted()
  const { drive, videos } = workspace
  const existing = (await children(drive, videos.id, signal)).find(item =>
    item.ownedByMe && item.sha256Checksum === hash && item.capabilities?.canDownload)
  if (existing) return confirmed(await drive.metadata(existing, signal), existing.id, hash)
  report('Uploading video · 0%')
  return createPrivate(workspace, videos, file.name, file, hash, signal, report)
}

export async function saveLocal(
  workspace: ConnectedWorkspace, snapshot: Breakdown, file: File | undefined,
  signal: AbortSignal, report: Report,
) {
  signal = AbortSignal.any([workspace.signal, signal])
  signal.throwIfAborted()
  const plan = { ...snapshot }
  if (plan.video?.kind === 'local') {
    if (!file || file.name !== plan.video.fileName) throw new DriveError('Re-open your video before saving, or cancel.')
    // Check annotations and the document destination before uploading any bytes.
    await checkDestination(workspace, plan, signal)
    const video = await uploadVideo(workspace, file, signal, report)
    plan.video = { kind: 'drive', id: video.id, resourceKey: video.resourceKey }
  }
  signal.throwIfAborted()
  report('Saving Breakdown…')
  return createDocument(workspace, plan, signal)
}
