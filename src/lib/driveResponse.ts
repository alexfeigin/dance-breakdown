import { UserFacingError } from './userFacingError'

export const fields = 'id,name,mimeType,trashed,explicitlyTrashed,appProperties,viewedByMeTime,ownedByMe,parents,shared,resourceKey,size,sha256Checksum,capabilities(canShare,canCopy,canEdit,canDownload,canTrash,canUntrash,canDelete,canAddChildren)'
export const folderType = 'application/vnd.google-apps.folder'
export const driveExpiredMessage = 'Drive access expired. Reconnect to continue.'
export class DriveError extends UserFacingError {}
export class AccessLost extends DriveError {}
/** Google no longer accepts the token, whatever the request was about. */
export class GrantExpired extends AccessLost {
  constructor() { super(driveExpiredMessage) }
}
export class FolderUnavailable extends DriveError {}

export async function responseError(response: Response, folderLookup: boolean) {
  if (response.status === 401) return new GrantExpired()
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
    return new AccessLost('Drive denied this request. Check permissions and reconnect.')
  }
  return new DriveError('Drive could not reach your workspace. Try again.')
}
