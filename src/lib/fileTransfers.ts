import { AccessLost, DriveError, fields, responseError } from './driveResponse'
import type { DriveFile, FileChange } from './drive'
import type { DriveReference } from './types'

export type Progress = (bytes: number) => void
export interface Upload extends DriveReference {
  // Only creates specify a parent. Edits keep the file's current name and location.
  create?: { parent: string; name: string }
  data: Blob
}

export interface FileTransfers {
  update(file: DriveFile, change: FileChange, signal: AbortSignal): Promise<DriveFile>
  reserve(signal: AbortSignal): Promise<string>
  metadata(file: DriveReference, signal: AbortSignal): Promise<DriveFile>
  download(file: DriveReference, signal: AbortSignal, progress?: Progress): Promise<Blob>
  upload(file: Upload, signal: AbortSignal, progress?: Progress): Promise<DriveFile>
}

export class MissingFile extends AccessLost {}

const origin = 'https://www.googleapis.com'
const files = '/drive/v3/files'

export function fileTransfers(token: string, grant: AbortSignal): FileTransfers {
  async function request(path: string, signal: AbortSignal, file?: DriveReference, init?: RequestInit) {
    const headers = new Headers(init?.headers)
    headers.set('Authorization', 'Bearer ' + token)
    if (file?.resourceKey) headers.set('X-Goog-Drive-Resource-Keys', file.id + '/' + file.resourceKey)
    const response = await fetch(origin + path, {
      ...init, headers, signal: AbortSignal.any([grant, signal]), cache: 'no-store',
    })
    if (response.status === 404) throw new MissingFile('File missing or inaccessible. Check Drive access and retry.')
    if (!response.ok) throw await responseError(response, false)
    return response
  }

  return {
    async update(file: DriveFile, change: FileChange, signal: AbortSignal): Promise<DriveFile> {
      const trash = 'trashed' in change
      const query = new URLSearchParams({ fields, ...(trash ? {} : change) })
      const response = await request(files + '/' + encodeURIComponent(file.id) + '?' + query, signal, file, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(trash ? change : {}),
      })
      const result: DriveFile = await response.json()
      if (result.id !== file.id || (trash ? !result.trashed : !result.parents?.includes(change.addParents))) {
        throw new DriveError('Change unconfirmed. Refresh Drive before retrying.')
      }
      return result
    },
    async reserve(signal) {
      const response = await request(files + '/generateIds?count=1&space=drive', signal)
      const id = (await response.json()).ids?.[0]
      if (!id) throw new DriveError('Could not reserve a Drive file. Retry the save.')
      return id
    },
    async metadata(file, signal) {
      const response = await request(files + '/' + encodeURIComponent(file.id) + '?fields=' + fields, signal, file)
      const result = await response.json()
      if (result.id !== file.id || result.trashed) throw new AccessLost('Check the file and trash in Drive, then retry.')
      return result
    },
    async download(file, signal, progress) {
      const response = await request(files + '/' + encodeURIComponent(file.id) + '?alt=media', signal, file)
      if (!response.body) throw new DriveError('Empty download. Retry the download.')
      const reader = response.body.getReader()
      const chunks: BlobPart[] = []
      let bytes = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        chunks.push(value)
        bytes += value.byteLength
        progress?.(bytes)
      }
      return new Blob(chunks, { type: response.headers.get('Content-Type') ?? '' })
    },
    async upload(file, signal, progress) {
      const { create, data, id } = file
      const path = '/upload' + files + (create ? '' : '/' + encodeURIComponent(id))
      const type = data.type || 'application/octet-stream'
      const response = await request(path + '?uploadType=resumable&fields=' + fields, signal, file, {
        method: create ? 'POST' : 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': type },
        body: JSON.stringify(create ? { id, name: create.name, parents: [create.parent], mimeType: type } : {}),
      })
      const session = new URL(response.headers.get('Location') ?? '')
      if (session.origin !== origin) throw new DriveError('Unexpected upload location. Reconnect and retry.')
      const result = await put(session, data, AbortSignal.any([grant, signal]), progress)
      if (!result.ok) throw await responseError(result, false)
      return result.json()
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
