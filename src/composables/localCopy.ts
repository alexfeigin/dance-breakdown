import { confirmCopySource, CopySourceChanged, isRecording, readCopySource, type CopySource, type VideoChoice } from '../lib/drive/driveCopy'
import type { ConnectedWorkspace } from '../lib/drive/drive'
import { DriveError } from '../lib/drive/driveErrors'
import { folderPathOf } from '../lib/drive/driveFolders'
import { downloadVideo } from '../lib/drive/driveVideo'
import { copyContent } from '../lib/breakdown/seed'
import { setLocalVideo } from './localVideos'
import { addLocalCopy } from './store'
import { untilAny } from '../lib/signals'

/**
 * Save a Drive Breakdown as a Local Breakdown. The recording comes first, so a
 * failed download leaves nothing behind. Its bytes stay readable without the
 * grant that downloaded them, until the local player releases them. The user's
 * own Breakdown keeps its folder.
 */
export async function saveLocally(
  target: Pick<ConnectedWorkspace, 'drive' | 'account' | 'signal' | 'breakdowns'>, source: CopySource, choice: VideoChoice,
  signal: AbortSignal, report: (message: string) => void, persist = true,
) {
  signal = untilAny(target.signal, signal)
  signal.throwIfAborted()
  report('Checking access…')
  const { file: document, breakdown, video } = await confirmCopySource(target.drive, source, choice, signal)
  const folder = await folderPathOf(target, document, signal)
  if (breakdown.video?.kind !== 'drive') return addLocalCopy(copyContent(breakdown, { folder }), signal)
  if (choice === 'none') return addLocalCopy(copyContent(breakdown, { video: null, folder }), signal)
  if (choice !== 'download') throw new DriveError('Choose what to do with the Video.')

  const transfer = new AbortController()
  let release: (() => Promise<void>) | undefined
  try {
    const result = await downloadVideo(target, { ...breakdown.video, resourceKey: video!.resourceKey },
      untilAny(signal, transfer.signal), report, persist)
    // The download reads the file again. It must still be the recording the user confirmed.
    if (!isRecording(video!, result.identity)) {
      throw new CopySourceChanged(await readCopySource(target.drive, document, signal, undefined, source.keys))
    }
    release = await result.hold()
    signal.throwIfAborted()
    const file = new File([result.data], result.name, { type: result.data.type })
    report('Saving in this browser…')
    const copy = await addLocalCopy(copyContent(breakdown, { video: { kind: 'local', fileName: file.name }, folder }), signal)
    if (setLocalVideo(copy.id, file, release)) release = undefined
    return copy
  } finally {
    transfer.abort()
    void release?.()
  }
}
