import { shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { DriveFile } from '../lib/drive/drive'
import { finishDocument } from '../lib/drive/driveCreate'
import { draftedFiles, hasDraft, newDrafts, takeDraft } from '../lib/drive/driveDraft'
import { checkPath } from '../lib/drive/driveLibrary'
import { leaseName, leasesSupported, tryLease } from '../lib/drive/editLease'
import { UserFacingError } from '../lib/userFacingError'
import { breakdownTitle } from '../lib/wording'
import { ask } from './confirmation'
import { editsAt, stopEdits } from './driveEdits'
import type { Workspace } from './driveWorkspace'

/** Input that Drive doesn't have, such as after closing the tab. A Breakdown that never got there has no tile. */
export function useDriveDrafts(target: Workspace, signal: AbortSignal) {
  const account = target.account.permissionId
  /** Breakdowns that aren't in Drive yet, or not for certain. */
  const drafts = shallowRef<ReturnType<typeof newDrafts>>([])
  const drafted = shallowRef(new Set<string>())
  function read() {
    drafts.value = newDrafts(account)
    drafted.value = draftedFiles(account)
  }
  read()
  // Edits are still being saved after their page was left.
  watch(editsAt, read)
  useEventListener(window, 'storage', read)

  /** Returns the file and its folder if the Breakdown turned out to be in Drive. */
  async function discard(id: string): Promise<{ file: DriveFile; path: DriveFile[] } | undefined> {
    // This tab can still be saving it, so what the list knew may be out of date.
    const current = () => newDrafts(account).find(draft => draft.doc.id === id)
    const draft = current()
    if (!draft) return void read()
    const { title, doc } = draft
    const name = '“' + breakdownTitle(title) + '”'
    // It may have arrived although its answer didn't.
    const found = doc.hashes.length ? await target.drive.metadata({ id }, signal).catch(() => undefined) : undefined
    signal.throwIfAborted()
    const path = found && !found.trashed ? await checkPath(target.drive, doc.path, signal).catch(() => []) : []
    signal.throwIfAborted()
    if (!await ask({
      title: found ? 'Discard this draft?' : 'Discard this Breakdown?', action: 'Discard', destructive: true,
      message: found ? name + ' is in Google Drive and stays there. This removes the draft from this browser, with any edits since. This can’t be undone.'
        : doc.hashes.length ? name + ' was sent to Google Drive without an answer. If it arrived, it stays there, and Refresh shows it. This removes it from this browser and can’t be undone.'
          : name + ' is only in this browser. This can’t be undone.',
    }, signal)) return
    await stopEdits(account, id)
    // It was sent, or arrived, while the question was open. Then the answer was about something else.
    if (current()?.doc.hashes.length !== doc.hashes.length) return discard(id)
    // Asking the other tab to hand over would make it save this first.
    const lease = leasesSupported() ? await tryLease(leaseName(account, id), async () => 'busy') : undefined
    if (!lease && leasesSupported()) throw new UserFacingError('Another tab is editing this Breakdown. Discard the draft there.')
    try {
      while (hasDraft(account, id)) if (!takeDraft(account, id, lease?.id ?? 'discard').replace()) break
      finishDocument(account, id)
      if (found && path.length) return { file: found, path }
    } finally {
      lease?.release()
      read()
    }
  }
  return {
    drafts, read, discard,
    waiting: (file: DriveFile) => drafted.value.has(file.id) ? 'Has changes that are only on this device.' : undefined,
  }
}
