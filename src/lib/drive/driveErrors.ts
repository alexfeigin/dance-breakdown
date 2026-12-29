import { causedBy, UserFacingError } from '../userFacingError'

/*
 * What Drive's answers mean. Every request goes through `driveClient`, so the same answer is the same error everywhere.
 */

export class DriveError extends UserFacingError {
  /**
   * What an earlier try made can't be used any more, so the user's next one makes something new. This forgets the old one.
   * Only for whoever stopped the work: until that is stored, another tab could go on, and would make it a second time.
   */
  forget?: () => Promise<unknown>
}
/** Forget what the work can't use any more. Call it once the work is stopped for good. If it fails, the next try tells the user again. */
export async function forgetEarlier(cause: unknown) {
  for (let error = cause; error instanceof Error; error = error.cause) if (error instanceof DriveError) await error.forget?.().catch(() => {})
}
/** Drive can't do it right now, such as at a request limit. The same request can work a little later. */
export class DriveBusy extends DriveError {}
/** Drive has the file but no checksum for it yet, which can take a while. So what it holds isn't known. */
export class NotConfirmedYet extends DriveBusy {
  constructor(name: string) { super('Drive can’t confirm “' + name + '” yet. Try again later.') }
}
/** No answer. Whether Drive got the request isn't known. */
export class ConnectionLost extends Error {}
export class AccessLost extends DriveError {}
/** Google no longer accepts the token, whatever the request was about. */
export class GrantExpired extends AccessLost {
  constructor() { super('Drive access expired. Reconnect to continue.') }
}
/** This account can't see the file through this app. */
export class FileUnavailable extends AccessLost {}
/** Drive finds no such file. That can also mean lost access. */
export class MissingFile extends FileUnavailable {}
/** Drive confirmed the file is in the trash. Unlike a 404, this is not lost access. */
export class TrashedFile extends AccessLost {}
/** Drive answered for the file, and this account may not read its content. */
export class DownloadDenied extends AccessLost {}
export class InvitationRejected extends DriveError {}
/** There already is a file with the reserved ID, so an earlier request with it did arrive. */
export class AlreadyCreated extends DriveError {}

/** Drive's answer is about this file. An expired sign-in, a limit or a lost connection says nothing about it. */
export function cannotOpen(cause: unknown) {
  return cause instanceof MissingFile || cause instanceof TrashedFile || cause instanceof DownloadDenied
}

/** The same request can work later, without the user changing anything. */
export function isPassing(cause: unknown): boolean {
  return causedBy(cause, ConnectionLost) || causedBy(cause, DriveBusy)
}

export async function responseError(response: Response) {
  const { status } = response
  if (status === 401) return new GrantExpired()
  if (status === 404) return new MissingFile('File missing or inaccessible. Check Drive access and retry.')
  if (status === 409) return new AlreadyCreated('Drive already has this file. Check Drive before retrying.')
  if (status === 403 || status === 429) {
    const body = await response.json().catch(() => null)
    const reason = body?.error?.errors?.[0]?.reason
    if (status === 429 || /rateLimit/i.test(reason)) return new DriveBusy('Drive request limit reached. Try again later.')
    if (reason === 'accessNotConfigured') return new DriveError('The Google Drive API is disabled for this site.')
    if (reason === 'storageQuotaExceeded') return new DriveError('Drive storage is full. Free up space and retry.')
    if (reason === 'dailyLimitExceeded' || reason === 'quotaExceeded') return new DriveError('Drive quota reached. Try again later.')
    const denied = 'Drive denied this request. Check permissions and reconnect.'
    return reason === 'insufficientFilePermissions' || reason === 'appNotAuthorizedToFile' ? new FileUnavailable(denied) : new AccessLost(denied)
  }
  const message = 'Drive could not reach your workspace. Try again.'
  return status >= 500 ? new DriveBusy(message) : new DriveError(message)
}
