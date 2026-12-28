import { fileTransfers, type FileTransfers } from './fileTransfers'
import { DriveError, fields, FolderUnavailable, folderType, responseError } from './driveResponse'
import { drivePrefix } from './storageKeys'

export { DriveError, driveExpiredMessage, folderType, FolderUnavailable } from './driveResponse'

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  shared?: boolean
  resourceKey?: string
  sha256Checksum?: string
  headRevisionId?: string
  size?: string
  thumbnailLink?: string
  capabilities?: { canShare?: boolean; canCopy?: boolean; canEdit?: boolean; canDownload?: boolean; canTrash?: boolean; canUntrash?: boolean; canDelete?: boolean; canAddChildren?: boolean }
  /** Also set for what is inside a trashed folder. Drive sets that a little later than for the folder itself. */
  trashed?: boolean
  /** It was moved to the trash itself, not only a folder around it. */
  explicitlyTrashed?: boolean
  /** What this app keeps with the file. Only this app can read it. */
  appProperties?: { deletedAt?: string }
  /** When the connected account last viewed the file. */
  viewedByMeTime?: string
  ownedByMe?: boolean
  parents?: string[]
}

interface ParentChange { addParents: string; removeParents?: string }
/** `trashed: false` takes a file out of the trash and, with a move, into another folder in the same step. */
export type FileChange = { trashed: true } | ({ trashed: false } & (ParentChange | object)) | ParentChange

export interface Drive extends FileTransfers {
  account(): Promise<{ permissionId: string; emailAddress?: string; displayName?: string }>
  list(parent: string, pageToken?: string, attempt?: AbortSignal): Promise<{ files: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean }>
  /** Files other people own that this account can open and has authorized the app to use. */
  listShared(pageToken?: string, attempt?: AbortSignal): ReturnType<Drive['list']>
  /** Files this account has viewed, newest first, without folders and videos. Files never viewed can follow. */
  listViewed(pageToken?: string, attempt?: AbortSignal): ReturnType<Drive['list']>
  /** What was moved to the trash itself, among the files this app may use. */
  listTrashed(pageToken?: string, attempt?: AbortSignal): ReturnType<Drive['list']>
  /** Also answers for a file in the trash. */
  get(id: string): Promise<DriveFile>
  createFolder(parent: string, name: string, attempt?: AbortSignal): Promise<DriveFile>
}

const folders = { root: 'Dance Breakdown', videos: 'Videos', breakdowns: 'Breakdowns' }

export type ConnectedWorkspace = Awaited<ReturnType<typeof discoverWorkspace>> & {
  drive: Drive
  signal: AbortSignal
}

/** `rejected` is called when Google no longer accepts the token, before the request fails. */
export function googleDrive(token: string, signal: AbortSignal, rejected?: () => void): Drive {
  async function request(path: string, params: Record<string, string>, body?: object, attempt?: AbortSignal) {
    const response = await fetch('https://www.googleapis.com/drive/v3/' + path + '?' + new URLSearchParams(params), {
      method: body ? 'POST' : 'GET',
      signal: attempt ? AbortSignal.any([signal, attempt]) : signal,
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (response.status === 401) rejected?.()
    if (!response.ok) throw await responseError(response, path.startsWith('files/'))
    return response.json()
  }
  function list(q: string, fileFields: string, pageToken?: string, attempt?: AbortSignal, orderBy?: string) {
    return request('files', {
      q,
      fields: 'nextPageToken,incompleteSearch,files(' + fileFields + ')',
      ...(pageToken && { pageToken }),
      ...(orderBy && { orderBy }),
    }, undefined, attempt)
  }
  return {
    ...fileTransfers(token, signal, rejected),
    async account() {
      return (await request('about', { fields: 'user(permissionId,emailAddress,displayName)' })).user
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
    get: id => request('files/' + encodeURIComponent(id), { fields }),
    createFolder: (parent, name, attempt) => request('files', { fields }, { name, parents: [parent], mimeType: folderType }, attempt),
  }
}

export function children(drive: Drive, parent: string, signal: AbortSignal) {
  return everyPage((token, attempt) => drive.list(parent, token, attempt), signal)
}

/** Reads a whole listing. One that Drive calls incomplete fails, so a missing file is never read as absent. */
export async function everyPage(read: Drive['listShared'], signal: AbortSignal) {
  const files: DriveFile[] = []
  let token: string | undefined
  do {
    signal.throwIfAborted()
    const page = await read(token, signal)
    signal.throwIfAborted()
    if (page.incompleteSearch) throw new DriveError('Drive returned incomplete results. Try again.')
    files.push(...page.files)
    token = page.nextPageToken
  } while (token)
  return files
}

export async function discoverWorkspace(
  drive: Drive,
  cache: Pick<Storage, 'getItem' | 'setItem'>,
  signal: AbortSignal,
  confirmReplacement: (message: string) => boolean | Promise<boolean> = () => false,
) {
  const account = await drive.account()
  if (!account.permissionId) throw new DriveError('Could not identify the Drive account.')
  const prefix = drivePrefix + account.permissionId + ':'
  async function folder(parent: string, name: string) {
    const key = prefix + parent + ':' + name
    const known = cache.getItem(key)
    let warning = ''
    if (known) {
      try {
        const file = await drive.get(known)
        if (!file.trashed && file.ownedByMe && file.mimeType === folderType) return file
        warning = file.trashed
          ? 'Restore “' + name + '” from Drive trash to keep using it.'
          : 'The saved “' + name + '” folder is no longer an owned folder.'
      } catch (error) {
        if (!(error instanceof FolderUnavailable)) throw error
        warning = 'The saved “' + name + '” folder is missing or inaccessible.'
      }
    }
    const matches = (await children(drive, parent, signal)).filter(file =>
      file.id !== known && file.name === name && file.mimeType === folderType && file.ownedByMe)
    if (matches.length > 1) throw new DriveError('Multiple folders named “' + name + '”. Rename the extra folders in Drive and retry.')
    signal.throwIfAborted()
    // A 404 can mean lost access. Never silently fork a previously known workspace.
    if (known) {
      const action = matches.length ? 'Use the other folder with this name' : 'Create a new folder'
      const identity = account.emailAddress || account.displayName
      const accountLabel = identity ? 'Connected as ' + identity + '. ' : ''
      if (!await confirmReplacement(accountLabel + warning + ' ' + action + ' instead? Existing files will stay where they are.')) {
        throw new DriveError(warning + ' Reconnect after restoring access.')
      }
    }
    signal.throwIfAborted()
    const result = matches[0] ?? await drive.createFolder(parent, name, signal)
    signal.throwIfAborted()
    cache.setItem(key, result.id)
    return result
  }
  async function discover() {
    const root = await folder('root', folders.root)
    const videos = await folder(root.id, folders.videos)
    const breakdowns = await folder(root.id, folders.breakdowns)
    const files = await children(drive, breakdowns.id, signal)
    return { account, root, videos, breakdowns, files }
  }
  // Serialize discovery across tabs so they cannot both create the same missing folder.
  return navigator.locks ? navigator.locks.request(prefix, { signal }, discover) : discover()
}
