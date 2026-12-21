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
export class DriveError extends Error {}

export function googleDrive(token: string, signal: AbortSignal): Drive {
  async function request(path: string, params: Record<string, string>, body?: object) {
    const response = await fetch('https://www.googleapis.com/drive/v3/' + path + '?' + new URLSearchParams(params), {
      method: body ? 'POST' : 'GET',
      signal,
      cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (response.status === 401 || response.status === 403) throw new DriveError('Drive access expired or was denied. Reconnect to try again.')
    if (!response.ok) throw new DriveError('Drive could not reach your workspace. Check folder access and try again.')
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

export async function discoverWorkspace(drive: Drive, cache: Pick<Storage, 'getItem' | 'setItem'>, signal: AbortSignal) {
  const account = await drive.account()
  if (!account.permissionId) throw new DriveError('Could not identify the Drive account.')
  const prefix = 'wcs-sequence-planner:drive:' + account.permissionId + ':'
  async function folder(parent: string, name: string) {
    const key = prefix + parent + ':' + name
    const known = cache.getItem(key)
    if (known) {
      const file = await drive.get(known)
      if (file.trashed || !file.ownedByMe || file.mimeType !== folderType) {
        throw new DriveError('Restore the ' + name + ' folder in Drive and try again.')
      }
      return file
    }
    const matches = (await children(drive, parent)).filter(file =>
      file.name === name && file.mimeType === folderType && file.ownedByMe)
    if (matches.length > 1) throw new DriveError('Multiple folders named “' + name + '”. Rename the extra folders in Drive and retry.')
    signal.throwIfAborted()
    const result = matches[0] ?? await drive.createFolder(parent, name)
    cache.setItem(key, result.id)
    return result
  }
  async function discover() {
    const root = await folder('root', 'Dance Breakdown')
    const videos = await folder(root.id, 'Videos')
    const breakdowns = await folder(root.id, 'Breakdowns')
    const files = await children(drive, breakdowns.id)
    return { account, root, videos, breakdowns, files }
  }
  // Serialize discovery across tabs so they cannot both create the same missing folder.
  return navigator.locks ? navigator.locks.request(prefix, { signal }, discover) : discover()
}
