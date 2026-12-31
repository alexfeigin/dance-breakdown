import type { Drive, DriveFile } from './drive'
import { DownloadDenied, DriveError, NotConfirmedYet } from './driveErrors'
import { confirmed } from './driveOnce'
import { exportBreakdown, normalizeBpm } from '../breakdown/transfer'
import { DEFAULT_TITLES } from '../breakdown/slug'
import type { Breakdown, DriveReference, Segment, VideoRef } from '../breakdown/types'
import { examine, isObject } from '../migration/examine'
import { document as documentSchema } from '../migration/schemas'

/** What Drive has of a Breakdown. */
export interface DriveDocument {
  file: DriveFile
  breakdown: Breakdown
}

/** Drive returned the content, and it isn't a usable Breakdown. */
export class DamagedDocument extends DriveError {
  constructor() { super('Damaged or unsupported Breakdown. Check the original file in Drive.') }
}
/** A later version of the app wrote it. It may well be in use, so it isn't treated as damaged. */
export class NewerDocument extends DriveError {
  constructor() { super('A newer version of the app saved this Breakdown. Reload the page to update the app, then open it again.') }
}
/** The content can't be used here, whatever the reason. It stays as it is. */
export const unusable = (cause: unknown) => cause instanceof DamagedDocument || cause instanceof NewerDocument
const damaged = () => new DamagedDocument()
const identifier = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]+$/.test(value)

function validVideo(video: VideoRef | null) {
  if (video === null) return true
  return video?.kind === 'drive' && identifier(video.id) && (video.resourceKey === undefined || identifier(video.resourceKey))
}

const validSegment = (segment: Partial<Segment> | null) => identifier(segment?.id)
  && [segment!.title, segment!.notes, segment!.leaders, segment!.followers].every(value => typeof value === 'string')
  && (segment!.timestamp === null || (Number.isFinite(segment!.timestamp) && segment!.timestamp! >= 0))

/** Local import makes new IDs and tidies what it finds. Drive must give everything back exactly, or it isn't edited. */
export function validBreakdown(value: unknown): value is Breakdown {
  if (!isObject(value)) return false
  const { id, title, description, song, slug, bpm, createdAt, updatedAt, video, patterns: segments } = value as Partial<Breakdown>
  return identifier(id) && [title, description, song].every(text => typeof text === 'string')
    && (slug === null || typeof slug === 'string') && normalizeBpm(bpm) === bpm
    && Number.isFinite(createdAt) && Number.isFinite(updatedAt) && Number.isFinite(new Date(updatedAt!).getTime())
    && validVideo(video as VideoRef | null) && Array.isArray(segments) && segments.every(validSegment)
    && new Set(segments.map(segment => segment.id)).size === segments.length
}
const validFile = (value: unknown): value is { plans: [Breakdown] } => isObject(value) && value.app === 'wcs-sequence-planner' && value.kind === 'plan'
  && Array.isArray(value.plans) && value.plans.length === 1 && validBreakdown(value.plans[0])

/** The one decision about the version of a document, also of the one in a draft. */
export function readDocument(text: string): Breakdown {
  let content
  try { content = JSON.parse(text) } catch { throw damaged() }
  const examined = examine(documentSchema, content, validFile)
  if (examined.state === 'newer') throw new NewerDocument()
  if (!('value' in examined)) throw damaged()
  return examined.value.plans[0]
}

/** The same content always gives the same bytes. */
const contentOf = (breakdown: Breakdown) => ({ ...exportBreakdown(breakdown), exportedAt: new Date(breakdown.updatedAt).toISOString() })
const encode = (breakdown: Breakdown) => new Blob([JSON.stringify(contentOf(breakdown))], { type: 'application/json' })

export async function openDocument(drive: Drive, ref: DriveReference, signal: AbortSignal, cached?: DriveDocument): Promise<DriveDocument> {
  if (!identifier(ref.id)) throw damaged()
  let file = await readable(drive, ref, signal)
  // Check current rights even on a cache hit. Only reuse identical content.
  if (cached && cached.file.id === file.id && file.sha256Checksum && file.sha256Checksum === cached.file.sha256Checksum) {
    return { ...cached, file }
  }
  let data = await drive.download(file, signal)
  // Drive can take a while to compute a checksum. Edits need one to say which version they are based on.
  let hash = await checksum(data)
  if (file.sha256Checksum && file.sha256Checksum !== hash) {
    // It changed in between, or one of the two answers was old. An edit of these bytes would replace a version that nobody saw.
    file = await readable(drive, ref, signal)
    data = await drive.download(file, signal)
    hash = await checksum(data)
    if (file.sha256Checksum && file.sha256Checksum !== hash) throw new NotConfirmedYet(file.name)
  }
  return { file: { ...file, sha256Checksum: hash }, breakdown: readDocument(await data.text()) }
}
async function readable(drive: Drive, ref: DriveReference, signal: AbortSignal) {
  const file = await drive.metadata(ref, signal)
  if (!file.capabilities?.canDownload) throw new DownloadDenied('Download denied. Ask the owner for access.')
  return file
}

/**
 * A remembered document, if its checksum is that of its content. It then stands in for the one in Drive, so nothing
 * else that was stored with it is trusted. Undefined for bytes that the app didn't write itself: those are read again.
 */
export async function rememberedDocument({ file, breakdown }: DriveDocument): Promise<DriveDocument | undefined> {
  return file.sha256Checksum === await checksum(encode(breakdown)) ? { file, breakdown } : undefined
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

/** Replace the content of a file, if this account may and Drive still has `expectedHash`. Nothing can keep Drive from changing right after that check (#116). */
export async function saveEdits(
  drive: Drive, ref: DriveReference, breakdown: Breakdown, signal: AbortSignal, expectedHash?: string,
  beforeUpload?: (hash: string, current: DriveFile) => void,
  /** The title in Drive before this save. A file named by it follows the new one. */
  before?: string,
): Promise<DriveDocument> {
  const { data, hash } = await documentFile(breakdown)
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
  return { file: { ...confirmed(file, ref.id, hash) }, breakdown }
}

export async function documentFile(breakdown: Breakdown) {
  if (!validFile(contentOf(breakdown))) throw damaged()
  const data = encode(breakdown)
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
