import { DriveError, type Drive, type DriveFile } from './drive'
import type { Grant, Permission } from './fileTransfers'
import type { DriveReference } from './types'

export function driveUrl(ref: DriveReference) {
  const url = new URL('https://drive.google.com/open')
  url.searchParams.set('id', ref.id)
  if (ref.resourceKey) url.searchParams.set('resourcekey', ref.resourceKey)
  return url.href
}

export function appUrl(file: DriveReference) {
  const url = new URL(location.pathname, location.origin)
  url.hash = '/drive/' + encodeURIComponent(file.id) + (file.resourceKey ? '?resourcekey=' + encodeURIComponent(file.resourceKey) : '')
  return url.href
}

export function recipient(p: Grant) {
  return p.emailAddress || p.domain || (p.type === 'anyone' ? 'Anyone' : 'Unknown recipient')
}

export function manageable(p: Permission) {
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
export async function share(drive: Drive, doc: DriveFile, video: DriveFile | undefined, email: string,
  role: 'reader' | 'writer', signal: AbortSignal) {
  let documentResult
  try {
    if (video) await writable(drive, video, signal)
    documentResult = await grantAtLeast(drive, doc, email, role, signal)
  } catch (error) {
    signal.throwIfAborted()
    const reason = error instanceof DriveError ? error.message : 'Check Drive before retrying.'
    return 'Breakdown: Access unconfirmed. ' + (video ? 'Video: No change attempted. ' : '') + reason
  }
  if (!video) return 'Breakdown: ' + documentResult + '.'
  let videoResult
  try {
    const current = await writable(drive, doc, signal)
    if (!matching(current.permissions, email)) throw changed()
    videoResult = await grantAtLeast(drive, video, email, 'reader', signal)
  } catch {
    signal.throwIfAborted()
    videoResult = 'Access unconfirmed. Check Drive or retry sharing'
  }
  return 'Breakdown: ' + documentResult + '. Video: ' + videoResult + '.'
}

function exactGrant(p: Permission): Grant | undefined {
  if (!manageable(p) || p.expirationTime) return
  const { type, role, emailAddress, domain, allowFileDiscovery } = p
  if (emailAddress && (type === 'user' || type === 'group')) return { type, role, emailAddress }
  if (typeof allowFileDiscovery !== 'boolean') return
  if (type === 'domain' && domain) return { type, role, domain, allowFileDiscovery }
  if (type === 'anyone') return { type, role, allowFileDiscovery }
}

// Compare the item with its parent before moving. Restore only a lost
// role, never a parent grant that was absent on the item.
export async function inherited(drive: Drive, parent: DriveFile, item: DriveFile, signal: AbortSignal) {
  const source = await drive.permissions(parent, signal)
  const previous = await drive.permissions(item, signal)
  return previous.flatMap(p => {
    const parentGrant = source.find(s => s.id === p.id && !s.deleted)
    if (!parentGrant || p.role === 'owner' || p.deleted) return []
    // A temporary folder grant must never become permanent on the item.
    return [{ ...p, expirationTime: p.expirationTime ?? parentGrant.expirationTime }]
  })
}

export async function restoreAccess(drive: Drive, moved: DriveFile, previous: Permission[], signal: AbortSignal) {
  const failed: string[] = []
  for (const p of previous) {
    signal.throwIfAborted()
    try {
      const { file, permissions } = await access(drive, moved, signal)
      const current = permissions.find(other => other.id === p.id)
      const rank = ['reader', 'commenter', 'writer', 'owner']
      if (current && !current.deleted && rank.indexOf(current.role) >= rank.indexOf(p.role)) continue
      const grant = exactGrant(p)
      if (!file.ownedByMe || !file.capabilities?.canShare || !grant || (current && (!manageable(current) || current.expirationTime))) {
        failed.push(recipient(p))
        continue
      }
      signal.throwIfAborted()
      await drive.changePermission(file, current ? { id: current.id, role: p.role } : { create: grant }, signal)
    } catch {
      signal.throwIfAborted()
      failed.push(recipient(p))
    }
  }
  return failed
}
