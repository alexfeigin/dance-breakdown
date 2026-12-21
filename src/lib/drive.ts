import { UserFacingError } from './userFacingError'
import { drivePrefix } from './storageKeys'

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  trashed?: boolean
  ownedByMe?: boolean
  parents?: string[]
}

export interface Drive {
  account(): Promise<{ permissionId: string; emailAddress?: string; displayName?: string }>
  list(parent: string, pageToken?: string): Promise<{ files: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean }>
  get(id: string): Promise<DriveFile>
  createFolder(parent: string, name: string): Promise<DriveFile>
}

export const folderType = 'application/vnd.google-apps.folder'
const fields = 'id,name,mimeType,trashed,ownedByMe,parents'
const folders = { root: 'Dance Breakdown', videos: 'Videos', breakdowns: 'Breakdowns' }
export const driveExpiredMessage = 'Drive access expired. Reconnect to continue.'
export class DriveError extends UserFacingError {}
export class FolderUnavailable extends DriveError {}

async function responseError(response: Response, folderLookup: boolean) {
  if (response.status === 401) return new DriveError(driveExpiredMessage)
  if (folderLookup && response.status === 404) return new FolderUnavailable('The Drive folder is missing or inaccessible.')
  if (response.status === 403 || response.status === 429) {
    const body = await response.json().catch(() => null)
    const reason = body?.error?.errors?.[0]?.reason
    if (response.status === 429 || /rateLimit/i.test(reason)) return new DriveError('Drive request limit reached. Try again later.')
    if (reason === 'accessNotConfigured') return new DriveError('The Google Drive API is disabled for this site.')
    if (reason === 'storageQuotaExceeded') return new DriveError('Drive storage is full. Free up space and retry.')
    if (reason === 'dailyLimitExceeded' || reason === 'quotaExceeded') return new DriveError('Drive quota reached. Try again later.')
    if (folderLookup && (reason === 'insufficientFilePermissions' || reason === 'appNotAuthorizedToFile')) {
      return new FolderUnavailable('Drive denied access to this folder.')
    }
    return new DriveError('Drive denied this request. Check permissions and reconnect.')
  }
  return new DriveError('Drive could not reach your workspace. Try again.')
}

export function googleDrive(token: string, signal: AbortSignal): Drive {
  async function request(path: string, params: Record<string, string>, body?: object) {
    const response = await fetch('https://www.googleapis.com/drive/v3/' + path + '?' + new URLSearchParams(params), {
      method: body ? 'POST' : 'GET',
      signal,
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw await responseError(response, path.startsWith('files/'))
    return response.json()
  }
  return {
    async account() {
      return (await request('about', { fields: 'user(permissionId,emailAddress,displayName)' })).user
    },
    list(parent, pageToken) {
      return request('files', {
        q: "trashed=false and '" + parent + "' in parents",
        fields: 'nextPageToken,incompleteSearch,files(' + fields + ')',
        ...(pageToken && { pageToken }),
      })
    },
    get: id => request('files/' + encodeURIComponent(id), { fields }),
    createFolder: (parent, name) => request('files', { fields }, { name, parents: [parent], mimeType: folderType }),
  }
}

async function children(drive: Drive, parent: string) {
  const files: DriveFile[] = []
  let token: string | undefined
  do {
    const page = await drive.list(parent, token)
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
  confirmReplacement: (message: string) => boolean = () => false,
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
    const matches = (await children(drive, parent)).filter(file =>
      file.id !== known && file.name === name && file.mimeType === folderType && file.ownedByMe)
    if (matches.length > 1) throw new DriveError('Multiple folders named “' + name + '”. Rename the extra folders in Drive and retry.')
    signal.throwIfAborted()
    // A 404 can mean lost access. Never silently fork a previously known workspace.
    if (known) {
      const action = matches.length ? 'Use the other folder with this name' : 'Create a new folder'
      const identity = account.emailAddress || account.displayName
      const accountLabel = identity ? 'Connected as ' + identity + '. ' : ''
      if (!confirmReplacement(accountLabel + warning + ' ' + action + ' instead? Existing files will stay where they are.')) {
        throw new DriveError(warning + ' Reconnect after restoring access.')
      }
    }
    const result = matches[0] ?? await drive.createFolder(parent, name)
    signal.throwIfAborted()
    cache.setItem(key, result.id)
    return result
  }
  async function discover() {
    const root = await folder('root', folders.root)
    const videos = await folder(root.id, folders.videos)
    const breakdowns = await folder(root.id, folders.breakdowns)
    const files = await children(drive, breakdowns.id)
    return { account, root, videos, breakdowns, files }
  }
  // Serialize discovery across tabs so they cannot both create the same missing folder.
  return navigator.locks ? navigator.locks.request(prefix, { signal }, discover) : discover()
}
