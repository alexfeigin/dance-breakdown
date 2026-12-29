import { hasDraft } from '../lib/drive/driveDraft'
import { openDocument } from '../lib/drive/driveDocuments'
import { cannotOpen } from '../lib/drive/driveErrors'
import { changeVideo } from '../lib/drive/driveVideoChoice'
import { uploadVideo, VideoNeeded } from '../lib/drive/driveSave'
import { leasedWorkspace, leaseName, leasesSupported, tryLease } from '../lib/drive/editLease'
import type { Breakdown, DriveReference } from '../lib/breakdown/types'
import { explain } from '../lib/userFacingError'
import { about, breakdownTitle } from '../lib/wording'
import type { VideoWork } from '../lib/drive/workState'
import type { Workspace } from './driveWorkspace'
import { carryOut } from './driveWork'
import { tell } from './messages'

/*
 * A video file for a Drive Breakdown. While its page is there, `DriveView` puts it in the Breakdown. This is what
 * happens without the page, such as after a reload.
 */

const driveVideo = ({ video }: Breakdown) => video?.kind === 'drive' ? video.id : undefined
export const videoWork = (target: Workspace, document: DriveReference, breakdown: Breakdown, file: File): VideoWork => ({
  kind: 'video', account: target.account.permissionId, of: document.id, going: true, at: Date.now(),
  document: { id: document.id, resourceKey: document.resourceKey }, title: breakdown.title, fileName: file.name, previous: driveVideo(breakdown),
})

/** The Video is in Drive, and this tab didn't put it in the Breakdown. An earlier try can have, without an answer. */
export function tellVideoWaits(target: Workspace, { fileName, title }: VideoWork) {
  tell('“' + fileName + '” is in your Videos folder. “' + breakdownTitle(title) + '” may not use it yet. Open it to check, and to add the Video from there.',
    { tone: 'warning', signal: target.accountSignal })
}

/** Use the Video in the Breakdown, if nobody is editing that and it still has the Video that this one was to replace. */
async function attach(target: Workspace, { account, document, previous }: VideoWork, video: DriveReference, signal: AbortSignal, report: (text: string) => void) {
  const lease = leasesSupported() ? await tryLease(leaseName(account, document.id), async () => 'busy') : undefined
  if (!lease) return false
  try {
    if (hasDraft(account, document.id)) return false
    const found = await openDocument(target.drive, document, signal).catch(cause => {
      // Never saved to Drive, deleted, or no access any more.
      if (cannotOpen(cause)) return undefined
      throw cause
    })
    if (!found) return false
    const current = driveVideo(found.breakdown)
    if (current === video.id) return true
    if (current !== previous || !found.file.capabilities?.canEdit) return false
    const result = await changeVideo(leasedWorkspace(target, lease), found.file, found.breakdown, video, signal, report)
    target.documents.remember(result.file, result.breakdown)
    return true
  } finally {
    lease.release()
  }
}

/** Go on with an upload that was interrupted. */
export async function carryOutVideo(target: Workspace, work: VideoWork) {
  const ending = await carryOut(target, work, {
    text: ({ fileName }) => 'Going on with uploading “' + fileName + '”…', cancel: 'Cancel upload', continued: true,
    async run(work, { signal, report, file }) {
      if (!file) throw new VideoNeeded()
      const { id, resourceKey } = await uploadVideo(target, file, signal, report)
      return attach(target, work, { id, resourceKey }, signal, report)
    },
  })
  const { accountSignal } = target
  const title = breakdownTitle(work.title)
  if (ending.state === 'done') {
    if (ending.value) tell(about(title, 'Video change saved.'), { signal: accountSignal })
    else tellVideoWaits(target, work)
  } else if (ending.state === 'stopped') {
    tell(about(title, 'The upload of “' + work.fileName + '” was stopped. The Breakdown may use it already, so check that before you choose it again.'), { tone: 'warning', signal: accountSignal })
  } else if (ending.state === 'failed') {
    tell(about(title, 'It isn’t confirmed that “' + work.fileName + '” was added. ' + (ending.cause instanceof VideoNeeded
      ? 'The page closed meanwhile, and this browser could not keep the file. '
      : explain(ending.cause) ? explain(ending.cause) + ' ' : '') + 'If the Breakdown doesn’t use it, choose the file again.'), { tone: 'error', signal: accountSignal })
  }
}
