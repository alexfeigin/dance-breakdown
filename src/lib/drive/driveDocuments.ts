import type { Drive, DriveFile } from './drive'
import { DownloadDenied, DriveError, NotConfirmedYet } from './driveErrors'
import { confirmed } from './driveOnce'
import { exportBreakdown, normalizeBpm } from '../breakdown/transfer'
import { DEFAULT_TITLES } from '../breakdown/slug'
import type { Breakdown, DriveReference, VideoRef } from '../breakdown/types'

/** What this version writes to Drive and into drafts, and the only one that it edits. Exports are already at 2, and Drive follows with #128. */
const DOCUMENT_VERSION = 1
/** A Drive document. Not for a file that the user downloads, which is `exportBreakdown`. */
export const documentContent = (breakdown: Breakdown) => ({ ...exportBreakdown(breakdown), schemaVersion: DOCUMENT_VERSION })

/** Drive returned the content, and it isn't a usable Breakdown. */
export class DamagedDocument extends DriveError {
  constructor() { super('Damaged or unsupported Breakdown. Check the original file in Drive.') }
}
const damaged = () => new DamagedDocument()
const identifier = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)

function validVideo(video: VideoRef | null) {
  if (video === null) return true
  return video?.kind === 'drive' && identifier(video.id) && (video.resourceKey === undefined || identifier(video.resourceKey))
}

// Local import intentionally regenerates IDs and normalizes annotations. Drive must
// round-trip them exactly, or refuse to edit the document.
export function readDocument(text: string): Breakdown {
  let envelope
  try { envelope = JSON.parse(text) } catch { throw damaged() }
  if (envelope?.app !== 'wcs-sequence-planner' || envelope.kind !== 'plan'
    || envelope.schemaVersion !== DOCUMENT_VERSION || !Array.isArray(envelope.plans)
    || envelope.plans.length !== 1) throw damaged()
  const breakdown: Breakdown = envelope.plans[0]
  if (!identifier(breakdown?.id) || typeof breakdown.title !== 'string'
    || typeof breakdown.description !== 'string' || typeof breakdown.song !== 'string'
    || (breakdown.slug !== null && typeof breakdown.slug !== 'string') || normalizeBpm(breakdown.bpm) !== breakdown.bpm
    || !Number.isFinite(breakdown.createdAt) || !Number.isFinite(breakdown.updatedAt)
    || !Number.isFinite(new Date(breakdown.updatedAt).getTime())
    || !validVideo(breakdown.video) || !Array.isArray(breakdown.patterns)) throw damaged()
  const ids = new Set<string>()
  for (const p of breakdown.patterns) {
    if (!identifier(p?.id) || ids.has(p.id)
      || ![p.title, p.notes, p.leaders, p.followers].every(value => typeof value === 'string')
      || (p.timestamp !== null && (!Number.isFinite(p.timestamp) || p.timestamp < 0))) throw damaged()
    ids.add(p.id)
  }
  return breakdown
}

function documentData(breakdown: Breakdown) {
  const text = JSON.stringify({ ...documentContent(breakdown), exportedAt: new Date(breakdown.updatedAt).toISOString() })
  readDocument(text)
  return new Blob([text], { type: 'application/json' })
}

export async function openDocument(
  drive: Drive, ref: DriveReference, signal: AbortSignal, cached?: { file: DriveFile; breakdown: Breakdown },
) {
  if (!identifier(ref.id)) throw damaged()
  const file = await drive.metadata(ref, signal)
  if (!file.capabilities?.canDownload) throw new DownloadDenied('Download denied. Ask the owner for access.')
  // Check current rights even on a cache hit. Only reuse identical content.
  if (cached && cached.file.id === file.id && file.sha256Checksum && file.sha256Checksum === cached.file.sha256Checksum) {
    return { file, breakdown: cached.breakdown }
  }
  const data = await drive.download(file, signal)
  // Drive can take a while to compute a checksum. Edits need one to say which version they are based on.
  return { file: file.sha256Checksum ? file : { ...file, sha256Checksum: await checksum(data) }, breakdown: readDocument(await data.text()) }
}

export async function checksum(data: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await data.arrayBuffer())
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export class RevisionChanged extends DriveError {
  constructor(readonly currentHash?: string) {
    super('Breakdown changed in Drive. Reopen it before trying again.')
  }
}
export class EditingDenied extends DriveError {}

export const fileName = (title: string) => (title.trim() || 'Untitled') + '.breakdown'

/** The name a file gets with its new title, or nothing to keep it. Someone who renamed the file in Drive chose its name. */
function newName(current: string, before: string | undefined, title: string) {
  const named = [...DEFAULT_TITLES, ...(before === undefined ? [] : [before])].some(old => current === fileName(old))
  return named && current !== fileName(title) ? fileName(title) : undefined
}

export async function saveEdits(
  drive: Drive, ref: DriveReference, breakdown: Breakdown, signal: AbortSignal,
  expectedHash?: string, beforeUpload?: (hash: string, current: DriveFile) => void,
  /** The title in Drive before this save. A file named by it follows the new one. */
  before?: string,
) {
  const data = documentData(breakdown)
  const hash = await checksum(data)
  const current = await drive.metadata(ref, signal)
  if (!current.capabilities?.canDownload) throw new DownloadDenied('Download denied. Ask the owner for access.')
  if (!current.capabilities.canEdit) throw new EditingDenied('Editing denied. Check your Drive access.')
  if (expectedHash && !current.sha256Checksum) throw new NotConfirmedYet(current.name)
  if (expectedHash && current.sha256Checksum !== expectedHash) {
    throw new RevisionChanged(current.sha256Checksum)
  }
  signal.throwIfAborted()
  beforeUpload?.(hash, current)
  const file = await drive.upload({ id: ref.id, resourceKey: ref.resourceKey, data, rename: newName(current.name, before, breakdown.title) }, signal)
  return confirmed(file, ref.id, hash)
}

export async function documentFile(breakdown: Breakdown) {
  const data = documentData(breakdown)
  return { data, hash: await checksum(data), name: fileName(breakdown.title) }
}

/** The file as Drive has it, if its content is still what the caller knows. */
export async function currentDocument(drive: Drive, file: DriveFile, signal: AbortSignal) {
  const current = await drive.metadata(file, signal)
  if (!file.sha256Checksum || current.sha256Checksum !== file.sha256Checksum) {
    throw new DriveError('Could not confirm the current Breakdown. Reopen it before trying again.')
  }
  return current
}
