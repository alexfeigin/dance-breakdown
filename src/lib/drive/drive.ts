import { DriveError, FileUnavailable } from './driveErrors'
import { createFolderOnce } from './driveFolderOnce'
import { drivePrefix } from '../storageKeys'
import type { DriveReference } from '../breakdown/types'

export const folderType = 'application/vnd.google-apps.folder'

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

export interface DriveAccount { permissionId: string; emailAddress?: string; displayName?: string }
/** How the app calls an account. Google can leave out both of its names. */
export const accountName = ({ emailAddress, displayName }: DriveAccount) => emailAddress || displayName || 'the connected account'

/** Everything the app asks of Drive. `driveClient` is the real one. */
export interface Drive {
  account(): Promise<DriveAccount>
  list(parent: string, pageToken?: string, attempt?: AbortSignal): Promise<{ files: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean }>
  /** Files other people own that this account can open and has authorized the app to use. */
  listShared(pageToken?: string, attempt?: AbortSignal): ReturnType<Drive['list']>
  /** Files this account has viewed, newest first, without folders and Videos. Files never viewed can follow. */
  listViewed(pageToken?: string, attempt?: AbortSignal): ReturnType<Drive['list']>
  /** What was moved to the trash itself, among the files this app may use. */
  listTrashed(pageToken?: string, attempt?: AbortSignal): ReturnType<Drive['list']>
  /** Also answers for a file in the trash. `metadata` refuses those. */
  get(id: string): Promise<DriveFile>
  createFolder(parent: string, name: string, attempt?: AbortSignal, id?: string): Promise<DriveFile>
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

const folders = { root: 'Dance Breakdown', videos: 'Videos', breakdowns: 'Breakdowns' }

export type ConnectedWorkspace = Awaited<ReturnType<typeof discoverWorkspace>> & {
  drive: Drive
  signal: AbortSignal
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
        if (!(error instanceof FileUnavailable)) throw error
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
    const result = matches[0] ?? await createFolderOnce(drive, account.permissionId, parent, name, signal)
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
