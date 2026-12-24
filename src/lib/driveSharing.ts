import { DriveError, type Drive, type DriveFile } from './drive'
import { InvitationRejected, type Grant, type Permission } from './fileTransfers'
import type { DriveReference } from './types'

export function driveUrl(ref: DriveReference) {
  const url = new URL('https://drive.google.com/open')
  url.searchParams.set('id', ref.id)
  if (ref.resourceKey) url.searchParams.set('resourcekey', ref.resourceKey)
  return url.href
}

/**
 * A link to a Breakdown in this app. A recipient can't read the Breakdown before
 * approving it, so the link also names its Video. Google Picker can then ask for both at once.
 */
export function appUrl(file: DriveReference, video?: DriveReference) {
  const url = new URL(location.pathname, location.origin)
  const query = new URLSearchParams({
    ...(file.resourceKey && { resourcekey: file.resourceKey }),
    ...(video && { video: video.id }),
    ...(video?.resourceKey && { videokey: video.resourceKey }),
  }).toString()
  url.hash = '/drive/' + encodeURIComponent(file.id) + (query && '?' + query)
  return url.href
}

/** The files a link opened with. Links made before #17, and ones without a Video, name only the Breakdown. */
export function linkedFiles(fileId: string, query: Record<string, unknown>) {
  const valid = (value: unknown) => typeof value === 'string' && /^[\w-]+$/.test(value) ? value : undefined
  const video = valid(query.video)
  return {
    document: { id: fileId, resourceKey: valid(query.resourcekey) } as DriveReference,
    video: video === undefined ? undefined : { id: video, resourceKey: valid(query.videokey) } as DriveReference,
  }
}

export function recipient(p: Grant) {
  return p.emailAddress || p.domain || (p.type === 'anyone' ? 'Anyone' : 'Unknown recipient')
}

export function inheritedOnly(p: Permission) {
  return !!p.permissionDetails?.length && p.permissionDetails.every(detail => detail.inherited)
}

export function manageable(p: Permission) {
  return !inheritedOnly(p) && transferable(p)
}

export function transferable(p: Permission) {
  return !p.deleted && !p.pendingOwner && !p.view && ['writer', 'commenter', 'reader'].includes(p.role)
}

export async function access(drive: Drive, ref: DriveReference, signal: AbortSignal) {
  const file = await drive.metadata(ref, signal)
  const permissions = await drive.permissions(file, signal)
  return { file, permissions }
}
export type Access = Awaited<ReturnType<typeof access>>

const changed = () => new DriveError('Access or file changed. Refresh sharing and try again.')
async function writable(drive: Drive, expected: DriveFile, signal: AbortSignal) {
  const current = await access(drive, expected, signal)
  if (!current.file.capabilities?.canShare || expected.sha256Checksum !== current.file.sha256Checksum
    || expected.name !== current.file.name) throw changed()
  signal.throwIfAborted()
  return current
}

export async function changeRole(drive: Drive, file: DriveFile, before: Permission, role: 'reader' | 'writer' | undefined, signal: AbortSignal) {
  const current = await writable(drive, file, signal)
  const grant = current.permissions.find(p => p.id === before.id)
  if (!current.file.ownedByMe || !grant || !manageable(grant) || grant.role !== before.role) throw changed()
  await drive.changePermission(file, { id: grant.id, role }, signal)
  const after = (await drive.permissions(file, signal)).find(p => p.id === grant.id)
  if (after?.role !== role) throw changed()
}

function matching(list: Permission[], email: string) {
  const key = (address: string) => {
    const lower = address.toLowerCase()
    const gmail = /^([^@]+)@(gmail|googlemail)\.com$/.exec(lower)
    return gmail ? gmail[1].split('+')[0].replaceAll('.', '') + '@gmail.com' : lower
  }
  return list.find(p => !p.deleted && p.emailAddress && key(p.emailAddress) === key(email))
}

export async function grantAtLeast(drive: Drive, file: DriveFile, email: string, role: 'reader' | 'writer', signal: AbortSignal) {
  const { permissions } = await writable(drive, file, signal)
  const existing = matching(permissions, email)
  if (existing) {
    if (existing.view || existing.type !== 'user') throw changed()
    if (role === 'reader' || !['reader', 'commenter'].includes(existing.role)) return 'Existing access kept'
    if (!manageable(existing) || existing.expirationTime) throw changed()
    await drive.changePermission(file, { id: existing.id, role }, signal)
  } else {
    await drive.changePermission(file, { create: { type: 'user', emailAddress: email, role } }, signal)
  }
  return role === 'reader' ? 'Viewer granted' : 'Editor granted'
}

// Each attempt checks both files before the first write. After an uncertain
// response the next attempt reads again, including any successful first grant.
/** `unsure`: part of it was not done, or not confirmed. `nothing`: Drive refused, so nothing changed. */
export interface ShareResult { text: string; done: 'all' | 'unsure' | 'nothing' }

export async function share(drive: Drive, doc: DriveFile, video: DriveFile | undefined, email: string,
  role: 'reader' | 'writer', signal: AbortSignal) {
  const outcome = (text: string, done: ShareResult['done'] = 'unsure'): ShareResult => ({ text, done })
  let documentResult
  try {
    if (video) await writable(drive, video, signal)
    documentResult = await grantAtLeast(drive, doc, email, role, signal)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof InvitationRejected) return outcome('Breakdown: ' + error.message + (video ? ' Video: No change attempted.' : ''), 'nothing')
    const reason = error instanceof DriveError ? error.message : 'Check Drive before retrying.'
    return outcome('Breakdown: Access unconfirmed. ' + (video ? 'Video: No change attempted. ' : '') + reason)
  }
  if (!video) return outcome('Breakdown: ' + documentResult + '.', 'all')
  let videoResult
  try {
    let current = await writable(drive, doc, signal)
    if (!matching(current.permissions, email)) current = await writable(drive, doc, signal)
    if (!matching(current.permissions, email)) {
      return outcome('Breakdown: ' + documentResult + '. Video: No change attempted. Check the Breakdown grant in Drive before retrying.')
    }
    videoResult = await grantAtLeast(drive, video, email, 'reader', signal)
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof InvitationRejected) return outcome('Breakdown: ' + documentResult + '. Video: ' + error.message)
    return outcome('Breakdown: ' + documentResult + '. Video: Access unconfirmed. Check Drive or retry sharing.')
  }
  return outcome('Breakdown: ' + documentResult + '. Video: ' + videoResult + '.', 'all')
}

function exactGrant(p: Permission): Grant | undefined {
  if (!transferable(p) || p.expirationTime) return
  const { type, role, emailAddress, domain, allowFileDiscovery } = p
  if (emailAddress && (type === 'user' || type === 'group')) return { type, role, emailAddress }
  if (typeof allowFileDiscovery !== 'boolean') return
  if (type === 'domain' && domain) return { type, role, domain, allowFileDiscovery }
  if (type === 'anyone') return { type, role, allowFileDiscovery }
}

// A folder grant alone cannot distinguish delayed propagation from restricted
// inheritance. Only restore roles confirmed on the item before the move.
export async function inherited(drive: Drive, folders: DriveFile[], item: DriveFile, signal: AbortSignal) {
  const candidates = new Map<string, Permission>()
  for (const folder of folders) {
    for (const grant of await drive.permissions(folder, signal)) {
      if (grant.deleted || grant.role === 'owner') continue
      const earlier = candidates.get(grant.id)
      candidates.set(grant.id, { ...grant, expirationTime: grant.expirationTime ?? earlier?.expirationTime })
    }
  }
  async function snapshot() {
    const grants = await drive.permissions(item, signal)
    const confirmed: Permission[] = []
    const uncertain: string[] = []
    for (const source of candidates.values()) {
      const previous = grants.find(p => p.id === source.id && !p.deleted)
      if (!previous) uncertain.push(recipient(source))
      else if (previous.role !== 'owner' && !previous.permissionDetails?.some(detail =>
        detail.inherited === false && detail.role === previous.role)) {
        confirmed.push({ ...previous, expirationTime: previous.expirationTime ?? source.expirationTime })
      }
    }
    return { confirmed, uncertain }
  }
  const first = await snapshot()
  return first.uncertain.length ? snapshot() : first
}

const roles = ['reader', 'commenter', 'writer', 'owner']
function sufficient(current: Permission | undefined, previous: Permission) {
  return current && !current.deleted && roles.indexOf(current.role) >= roles.indexOf(previous.role)
}

export async function restoreAccess(
  drive: Drive, moved: DriveFile, previous: Awaited<ReturnType<typeof inherited>>, signal: AbortSignal,
) {
  const failed = [...previous.uncertain]
  for (const p of previous.confirmed) {
    signal.throwIfAborted()
    try {
      let state = await access(drive, moved, signal)
      let current = state.permissions.find(other => other.id === p.id)
      // A just-removed inherited grant may still be listed. Recheck once.
      // Without evidence of a direct grant we cannot promise it will stick.
      if (sufficient(current, p)) {
        state = await access(drive, moved, signal)
        current = state.permissions.find(other => other.id === p.id)
        if (sufficient(current, p)) {
          const direct = current?.permissionDetails?.some(detail =>
            detail.inherited === false && roles.indexOf(detail.role) >= roles.indexOf(p.role))
          if (!direct) failed.push(recipient(p))
          continue
        }
      }
      const grant = exactGrant(p)
      if (!state.file.ownedByMe || !state.file.capabilities?.canShare || !grant
        || (current && (!manageable(current) || current.expirationTime))) {
        failed.push(recipient(p))
        continue
      }
      signal.throwIfAborted()
      await drive.changePermission(state.file, current ? { id: current.id, role: p.role } : { create: grant }, signal)
    } catch {
      signal.throwIfAborted()
      failed.push(recipient(p))
    }
  }
  return failed
}
