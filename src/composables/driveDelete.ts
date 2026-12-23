import { deleteDocument, offerVideoTrash, VideoCleanupError } from '../lib/driveLibrary'
import type { DriveFile } from '../lib/drive'
import type { DriveReference } from '../lib/types'
import { fileSize } from '../lib/videoSize'
import { ask } from './confirmation'
import type { Workspace } from './drive'

export function confirmTrash(file: DriveFile, signal: AbortSignal) {
  return ask({
    title: 'Delete Breakdown?', message: 'Move “' + file.name + '” to Drive trash?', action: 'Delete Breakdown', destructive: true,
  }, signal)
}

/** Move this revision to Drive trash, after checking it and the account's rights again. */
export async function trashBreakdown(target: Workspace, file: DriveFile, signal: AbortSignal) {
  await deleteDocument(target.drive, file, signal)
  signal.throwIfAborted()
  target.removed(file.id)
}

/**
 * After a Breakdown stopped using this Video, offer to trash it if nothing else visible does.
 * Returns what went wrong, if anything. The Video is then kept or its state is said to be unknown.
 */
export async function offerUnusedVideo(target: Workspace, video: DriveReference, signal: AbortSignal) {
  try {
    await offerVideoTrash(target, target.references, video, signal, found => ask({
      title: 'Keep the previous video?',
      message: '“' + found.name + '” (' + fileSize(Number(found.size)) + '). No other use found in visible files. '
        + 'Others may still rely on this video outside the visible workspace, including exported Breakdown files. '
        + 'Moving it to trash can break their playback.',
      cancelLabel: 'Keep video', action: 'Move to trash', destructive: true,
    }, signal))
  } catch (cause) {
    signal.throwIfAborted()
    return cause instanceof VideoCleanupError ? cause.message : 'Could not check all video references. Video kept.'
  }
  signal.throwIfAborted()
}
