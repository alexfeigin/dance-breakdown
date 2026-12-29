import type { DriveFile } from '../lib/drive/drive'
import { createDocument, reserveDocument, type ConfirmShared } from '../lib/drive/driveCreate'
import { driveDraft, readDraft, takeDraft, type NewDocument } from '../lib/drive/driveDraft'
import { foldersOf } from '../lib/drive/driveFolders'
import { leasedDrive, leaseName, leasesSupported, tryLease } from '../lib/drive/editLease'
import { duplicateContent } from '../lib/breakdown/seed'
import type { Breakdown } from '../lib/breakdown/types'
import { explain, UserFacingError } from '../lib/userFacingError'
import { about } from '../lib/wording'
import { ask } from './confirmation'
import type { Workspace } from './driveWorkspace'
import { during, tell } from './messages'
import { untilAny } from '../lib/signals'

/* What the user is asked and told when a new Breakdown goes into a folder in Drive, and Duplicate there. */

export const confirmShared = (signal: AbortSignal): ConfirmShared => folder => ask({
  title: 'Create in a shared folder?', action: 'Create',
  message: 'People with access to “' + folder.name + '” will be able to see this Breakdown.',
}, signal)

/** The folder was shared after the last check. */
export function tellExposed(target: Workspace, file: DriveFile) {
  tell('The folder of “' + file.name + '” is shared, so other people may see this Breakdown. You can move or delete it in your library.',
    { tone: 'warning', signal: target.accountSignal })
}

/** What the user sees of a Breakdown, with edits that wait in this browser. */
async function latest(target: Workspace, file: DriveFile): Promise<Breakdown> {
  const { sha256Checksum: hash } = file
  const seen = target.documents.checksums(file.id)
  let draft
  try {
    draft = readDraft(target.account.permissionId, file.id, !hash ? [] : seen.includes(hash) ? seen : [hash])
  } catch {
    throw new UserFacingError('Its unsaved edits in this browser can’t be read, so it was not duplicated. Open it to check them first.')
  }
  return draft ?? (await target.documents.read(file, true)).breakdown
}

/**
 * Duplicate one of the user's own Breakdowns, in the same folder and with the same Video. It is a draft until Drive
 * has it, like any new Breakdown, so a fault loses nothing. `page` ends the question about a shared folder.
 * `shown` is what the page has, and `created` where a Breakdown goes that isn't in Drive itself yet.
 * Resolves to the ID of the duplicate, or to false if the user said no. Rejects if there is none.
 */
export function duplicateInDrive(target: Workspace, file: DriveFile, page: AbortSignal, shown?: Breakdown, created?: NewDocument) {
  return during('Duplicating…', async () => {
    const { drive, account, signal, breakdowns } = target
    const breakdown = duplicateContent(shown ?? await latest(target, file))
    const path = created?.path ?? await foldersOf(target, await drive.metadata(file, signal), signal) ?? [breakdowns]
    const confirm = confirmShared(untilAny(page, signal))
    const doc = await reserveDocument(target, path, confirm)
    if (!doc) return false
    // Nobody else knows this ID yet, so the lease is free. It keeps other tabs from saving the draft too.
    const lease = leasesSupported() ? await tryLease(leaseName(account.permissionId, doc.id), async () => 'busy') : undefined
    try {
      const draft = lease ? takeDraft(account.permissionId, doc.id, lease.id) : driveDraft(account.permissionId, doc.id)
      draft.create = doc
      try {
        draft.replace(breakdown)
      } catch (cause) {
        throw new UserFacingError('Browser storage is full, so it was not duplicated. Free some space, then try again.', { cause })
      }
      try {
        const made = await createDocument({ drive: lease ? leasedDrive(drive, lease) : drive, account, signal }, doc, breakdown, confirm, hash => {
          doc.hashes.push(hash)
          draft.replace(breakdown, undefined, [hash])
        })
        draft.replace()
        if (!made) return false
        target.documents.remember(made)
        target.added(made.file, made.path)
        if (made.exposed) tellExposed(target, made.file)
        tell('Breakdown duplicated', { signal: target.accountSignal })
      } catch (cause) {
        tell(about(breakdown.title, (explain(cause) ?? 'Google Drive hasn’t confirmed it.') + ' It is kept in this browser, and opening it from your library saves it.'),
          { tone: 'warning', signal: target.accountSignal })
      }
      return doc.id
    } finally {
      lease?.release()
    }
  }, { signal: target.accountSignal })
}
