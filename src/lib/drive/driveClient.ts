import { folderType, type Drive, type DriveFile, type FileChange, type Permission, type Progress } from './drive'
import { AccessLost, ConnectionLost, DriveError, InvitationRejected, responseError, TrashedFile } from './driveErrors'
import type { DriveReference } from '../breakdown/types'
import { untilAny } from '../signals'

/*
 * The one way to talk to Drive: every request, and what its answer means. Lint stops requests from anywhere else.
 */

const fields = 'id,name,mimeType,trashed,explicitlyTrashed,appProperties,viewedByMeTime,ownedByMe,parents,shared,resourceKey,size,sha256Checksum,capabilities(canShare,canCopy,canEdit,canDownload,canTrash,canUntrash,canDelete,canAddChildren)'
const origin = 'https://www.googleapis.com'
const api = '/drive/v3/'
const files = api + 'files'
const json = { 'Content-Type': 'application/json' }

/**
 * `token` is read for every request, because a renewal replaces it. `rejected` is called with the token that Google no
 * longer accepts, before the request fails.
 */
export function googleDrive(token: () => string, grant: AbortSignal, rejected?: (token: string) => void): Drive {
  /** An answer that isn't what was asked for, as the error it means. */
  async function check(response: Response, used?: string) {
    if (response.status === 401 && used) rejected?.(used)
    if (!response.ok) throw await responseError(response)
    return response
  }
  async function send(path: string, signal: AbortSignal | undefined, file?: DriveReference, init?: RequestInit) {
    const headers = new Headers(init?.headers)
    const used = token()
    headers.set('Authorization', 'Bearer ' + used)
    if (file?.resourceKey) headers.set('X-Goog-Drive-Resource-Keys', file.id + '/' + file.resourceKey)
    const until = untilAny(grant, signal)
    const response = await fetch(origin + path, { ...init, headers, signal: until, cache: 'no-store' }).catch(cause => {
      until.throwIfAborted()
      throw new ConnectionLost('No answer from Drive', { cause })
    })
    if (response.status === 401) rejected?.(used)
    return response
  }
  const request = async (...args: Parameters<typeof send>) => check(await send(...args))

  async function list(q: string, fileFields: string, pageToken?: string, attempt?: AbortSignal, orderBy?: string) {
    const query = new URLSearchParams({
      q,
      fields: 'nextPageToken,incompleteSearch,files(' + fileFields + ')',
      ...(pageToken && { pageToken }),
      ...(orderBy && { orderBy }),
    })
    return (await request(files + '?' + query, attempt)).json()
  }

  return {
    async account() {
      return (await (await request(api + 'about?fields=user(permissionId,emailAddress,displayName)', undefined)).json()).user
    },
    list: (parent, pageToken, attempt) => list("trashed=false and '" + parent + "' in parents", fields + ',thumbnailLink', pageToken, attempt),
    // Not `sharedWithMe`: that leaves out files shared only through a folder.
    listShared: (pageToken, attempt) => list("trashed=false and not 'me' in owners", fields, pageToken, attempt),
    listViewed: (pageToken, attempt) => list("trashed=false and mimeType != '" + folderType + "' and not mimeType contains 'video/'",
      fields, pageToken, attempt, 'viewedByMeTime desc'),
    async listTrashed(pageToken, attempt) {
      const page = await list('trashed=true', fields, pageToken, attempt)
      // Drive can't search for this. What is inside a trashed folder comes back with the folder.
      return { ...page, files: page.files.filter((file: DriveFile) => file.explicitlyTrashed) }
    },
    async get(id) {
      return (await request(files + '/' + encodeURIComponent(id) + '?fields=' + fields, undefined)).json()
    },
    async createFolder(parent, name, attempt, id) {
      const response = await request(files + '?fields=' + fields, attempt, undefined, {
        method: 'POST', headers: json, body: JSON.stringify({ id, name, parents: [parent], mimeType: folderType }),
      })
      return response.json()
    },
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
      if ('create' in change) {
        const response = await send(path + '?sendNotificationEmail=false', signal, file, {
          method: 'POST', headers: json, body: JSON.stringify(change.create),
        })
        if (response.status === 400) throw await invitationError(response)
        return (await (await check(response)).json()).id
      } else {
        await request(path + '/' + encodeURIComponent(change.id), signal, file, change.role
          ? { method: 'PATCH', headers: json, body: JSON.stringify({ role: change.role }) }
          : { method: 'DELETE' })
      }
    },
    async update(file: DriveFile, change: FileChange, signal: AbortSignal): Promise<DriveFile> {
      const trashed = 'trashed' in change ? change.trashed : undefined
      const { addParents, removeParents } = change as Partial<Record<'addParents' | 'removeParents', string>>
      const query = new URLSearchParams({ fields, ...(addParents && { addParents }), ...(removeParents && { removeParents }) })
      const response = await request(files + '/' + encodeURIComponent(file.id) + '?' + query, signal, file, {
        method: 'PATCH', headers: json,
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
        method: 'PATCH', headers: json, body: JSON.stringify({ viewedByMeTime: time }),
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
      const used = token()
      const response = await request(path + '?uploadType=resumable&fields=' + fields, signal, file, {
        method: create ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': type },
        body: JSON.stringify(create ? { id, name: create.name, parents: [create.parent], mimeType: type } : { name: rename }),
      })
      const session = new URL(response.headers.get('Location') ?? '')
      if (session.origin !== origin) throw new DriveError('Unexpected upload location. Reconnect and retry.')
      await file.beforeSend?.()
      const uploaded = await (await check(await put(session, data, untilAny(grant, signal), progress), used)).json()
      return { ...uploaded, resourceKey: uploaded.resourceKey ?? file.resourceKey }
    },
    async copy(source, create, signal) {
      const path = files + '/' + encodeURIComponent(source.id) + '/copy?ignoreDefaultVisibility=true&fields=' + fields
      const response = await request(path, signal, source, {
        method: 'POST', headers: json,
        body: JSON.stringify({ id: create.id, name: create.name, parents: [create.parent] }),
      })
      return response.json()
    },
  }
}

async function invitationError(response: Response) {
  const body = await response.json().catch(() => null)
  const message = body?.error?.message ?? body?.error?.errors?.[0]?.message ?? ''
  return new InvitationRejected(/notify people|no google account|not .*google account|doesn.t .*google account/i.test(message)
    ? 'Drive rejected the invitation. This address needs an email invitation. Use a Google Account address or enable “Notify people” in Drive.'
    : 'Drive rejected the invitation. Check the address and sharing settings in Drive.')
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
      else reject(new ConnectionLost('Invalid upload response'))
    }
    xhr.onerror = () => reject(new ConnectionLost('Upload failed'))
    xhr.onabort = () => reject(signal.reason)
    xhr.onloadend = () => signal.removeEventListener('abort', abort)
    signal.addEventListener('abort', abort)
    xhr.send(data)
  })
}
