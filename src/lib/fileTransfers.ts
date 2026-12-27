import { AccessLost, DriveError, fields, responseError } from './driveResponse'
import type { DriveFile, FileChange } from './drive'
import type { DriveReference } from './types'

export type Progress = (bytes: number) => void
export interface Upload extends DriveReference {
  // Only creates specify a parent. Edits keep the file's location, and its name unless `rename` gives another.
  create?: { parent: string; name: string }
  rename?: string
  data: Blob
  /** Called right before the content is sent. Throwing sends nothing. */
  beforeSend?: () => Promise<void>
}

export interface Permission {
  id: string
  type: string
  role: string
  emailAddress?: string
  domain?: string
  allowFileDiscovery?: boolean
  expirationTime?: string
  deleted?: boolean
  permissionDetails?: { inherited: boolean; role: string }[]
  pendingOwner?: boolean
  view?: string
}
export type Grant = Pick<Permission, 'type' | 'role' | 'emailAddress' | 'domain' | 'allowFileDiscovery'>
export type PermissionChange = { create: Grant } | { id: string; role?: string }

export interface FileTransfers {
  permissions(file: DriveReference, signal: AbortSignal): Promise<Permission[]>
  /** Returns the ID of a grant it created. */
  changePermission(file: DriveReference, change: PermissionChange, signal: AbortSignal): Promise<string | undefined>
  update(file: DriveFile, change: FileChange, signal: AbortSignal): Promise<DriveFile>
  /** Deletes a file, or a folder with everything in it, at once and without the trash. */
  deleteForever(file: DriveReference, signal: AbortSignal): Promise<void>
  /** Records when this account last viewed a file. Only metadata that Drive keeps for this account changes. */
  view(file: DriveReference, time: string, signal: AbortSignal): Promise<void>
  reserve(signal: AbortSignal): Promise<string>
  metadata(file: DriveReference, signal: AbortSignal): Promise<DriveFile>
  media(file: DriveReference, signal: AbortSignal): Promise<ReadableStream<Uint8Array>>
  download(file: DriveReference, signal: AbortSignal): Promise<Blob>
  upload(file: Upload, signal: AbortSignal, progress?: Progress): Promise<DriveFile>
  /** Drive duplicates the bytes itself. The result uses the reserved ID and none of the source's permissions. */
  copy(source: DriveReference, create: { id: string; parent: string; name: string }, signal: AbortSignal): Promise<DriveFile>
}

export class InvitationRejected extends DriveError {}
export class MissingFile extends AccessLost {}
/** Drive confirmed the file is in the trash. Unlike a 404, this is not lost access. */
export class TrashedFile extends AccessLost {}
/** Drive answered for the file, and this account may not read its content. */
export class DownloadDenied extends AccessLost {}

/** Drive's answer is about this file. An expired sign-in, a limit or a lost connection says nothing about it. */
export function cannotOpen(cause: unknown) {
  return cause instanceof MissingFile || cause instanceof TrashedFile || cause instanceof DownloadDenied
}

const origin = 'https://www.googleapis.com'
const files = '/drive/v3/files'

export function fileTransfers(token: string, grant: AbortSignal, rejected?: () => void): FileTransfers {
  async function request(path: string, signal: AbortSignal, file?: DriveReference, init?: RequestInit) {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', 'Bearer ' + token)
    if (file?.resourceKey) headers.set('X-Goog-Drive-Resource-Keys', file.id + '/' + file.resourceKey)
    const response = await fetch(origin + path, {
      ...init, headers, signal: AbortSignal.any([grant, signal]), cache: 'no-store',
    })
    if (response.status === 400 && init?.method === 'POST' && path.endsWith('/permissions?sendNotificationEmail=false')) {
      const body = await response.json().catch(() => null)
      const message = body?.error?.message ?? body?.error?.errors?.[0]?.message ?? ''
      if (/notify people|no google account|not .*google account|doesn.t .*google account/i.test(message)) {
        throw new InvitationRejected('Drive rejected the invitation. This address needs an email invitation. Use a Google Account address or enable “Notify people” in Drive.')
      }
      throw new InvitationRejected('Drive rejected the invitation. Check the address and sharing settings in Drive.')
    }
    if (response.status === 404) throw new MissingFile('File missing or inaccessible. Check Drive access and retry.')
    if (response.status === 401) rejected?.()
    if (!response.ok) throw await responseError(response, false)
    return response
  }

  return {
    async permissions(file, signal) {
      const all: Permission[] = []
      let pageToken: string | undefined
      do {
        const query = new URLSearchParams({
          fields: 'nextPageToken,permissions(id,type,role,emailAddress,domain,allowFileDiscovery,expirationTime,deleted,pendingOwner,view,permissionDetails(inherited,role))',
          ...(pageToken && { pageToken }),
        })
        const response = await request(files + '/' + encodeURIComponent(file.id) + '/permissions?' + query, signal, file)
        const page = await response.json()
        if (!Array.isArray(page.permissions) || page.permissions.some((p: Permission) => !p.id || !p.type || !p.role)) {
          throw new DriveError('Incomplete permissions. Check access in Drive.')
        }
        all.push(...page.permissions)
        pageToken = page.nextPageToken
      } while (pageToken)
      return all
    },
    async changePermission(file, change, signal) {
      const path = files + '/' + encodeURIComponent(file.id) + '/permissions'
      const headers = { 'Content-Type': 'application/json' }
      if ('create' in change) {
        const response = await request(path + '?sendNotificationEmail=false', signal, file, {
          method: 'POST', headers, body: JSON.stringify(change.create),
        })
        return (await response.json()).id
      } else {
        await request(path + '/' + encodeURIComponent(change.id), signal, file, change.role
          ? { method: 'PATCH', headers, body: JSON.stringify({ role: change.role }) }
          : { method: 'DELETE' })
      }
    },
    async update(file: DriveFile, change: FileChange, signal: AbortSignal): Promise<DriveFile> {
      const trashed = 'trashed' in change ? change.trashed : undefined
      const { addParents, removeParents } = change as Partial<Record<'addParents' | 'removeParents', string>>
      const query = new URLSearchParams({ fields, ...(addParents && { addParents }), ...(removeParents && { removeParents }) })
      const response = await request(files + '/' + encodeURIComponent(file.id) + '?' + query, signal, file, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        // Drive has no date of deletion for files in My Drive, so the app keeps one with the file.
        body: JSON.stringify(trashed === undefined ? {} : { trashed, appProperties: { deletedAt: trashed ? new Date().toISOString() : null } }),
      })
      const result: DriveFile = await response.json()
      if (result.id !== file.id || (trashed !== undefined && !!result.trashed !== trashed)
        || (addParents && !result.parents?.includes(addParents))) {
        throw new DriveError('Change unconfirmed. Refresh Drive before retrying.')
      }
      return result
    },
    async deleteForever(file, signal) {
      await request(files + '/' + encodeURIComponent(file.id), signal, file, { method: 'DELETE' })
    },
    async view(file, time, signal) {
      // A Viewer's response leaves the time out, although Drive stored it.
      await request(files + '/' + encodeURIComponent(file.id) + '?fields=id', signal, file, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ viewedByMeTime: time }),
      })
    },
    async reserve(signal) {
      const response = await request(files + '/generateIds?count=1&space=drive', signal)
      const id = (await response.json()).ids?.[0]
      if (!id) throw new DriveError('Could not reserve a Drive file. Retry the save.')
      return id
    },
    async metadata(file, signal) {
      const response = await request(files + '/' + encodeURIComponent(file.id) + '?fields=' + fields + ',headRevisionId', signal, file)
      const result = await response.json()
      if (result.trashed) throw new TrashedFile('Check the file and trash in Drive, then retry.')
      if (result.id !== file.id) throw new AccessLost('Check the file and trash in Drive, then retry.')
      return { ...result, resourceKey: result.resourceKey ?? file.resourceKey }
    },
    async media(file, signal) {
      const response = await request(files + '/' + encodeURIComponent(file.id) + '?alt=media', signal, file)
      if (!response.body) throw new DriveError('Empty download. Retry the download.')
      return response.body
    },
    async download(file, signal) {
      return new Response(await this.media(file, signal)).blob()
    },
    async upload(file, signal, progress) {
      const { create, rename, data, id } = file
      const path = '/upload' + files + (create ? '' : '/' + encodeURIComponent(id))
      const type = data.type || 'application/octet-stream'
      const response = await request(path + '?uploadType=resumable&fields=' + fields, signal, file, {
        method: create ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': type },
        body: JSON.stringify(create ? { id, name: create.name, parents: [create.parent], mimeType: type } : { name: rename }),
      })
      const session = new URL(response.headers.get('Location') ?? '')
      if (session.origin !== origin) throw new DriveError('Unexpected upload location. Reconnect and retry.')
      await file.beforeSend?.()
      const result = await put(session, data, AbortSignal.any([grant, signal]), progress)
      if (result.status === 401) rejected?.()
      if (!result.ok) throw await responseError(result, false)
      const uploaded = await result.json()
      return { ...uploaded, resourceKey: uploaded.resourceKey ?? file.resourceKey }
    },
    async copy(source, create, signal) {
      const path = files + '/' + encodeURIComponent(source.id) + '/copy?ignoreDefaultVisibility=true&fields=' + fields
      const response = await request(path, signal, source, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: create.id, name: create.name, parents: [create.parent] }),
      })
      return response.json()
    },
  }
}

// XHR exposes upload progress for the single PUT to the resumable session.
function put(session: URL, data: Blob, signal: AbortSignal, progress?: Progress) {
  return new Promise<Response>((resolve, reject) => {
    signal.throwIfAborted()
    const xhr = new XMLHttpRequest()
    xhr.open('PUT', session)
    const abort = () => xhr.abort()
    xhr.upload.onprogress = event => progress?.(event.loaded)
    xhr.onload = () => {
      if (xhr.status >= 200) resolve(new Response(xhr.responseText || null, { status: xhr.status }))
      else reject(new Error('Invalid upload response'))
    }
    xhr.onerror = () => reject(new Error('Upload failed'))
    xhr.onabort = () => reject(signal.reason)
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort)
    xhr.send(data)
  })
}
