import { shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import type { BreakdownAction } from '../lib/breakdown/breakdownActions'
import { downloadBreakdown } from '../lib/breakdown/downloads'
import type { DriveReference } from '../lib/breakdown/types'
import type { DriveFile } from '../lib/drive/drive'
import { DamagedDocument } from '../lib/drive/driveDocuments'
import { itemName, videoReference, withKey } from '../lib/drive/driveLibrary'
import { UserFacingError } from '../lib/userFacingError'
import { duplicateInDrive } from './createInDrive'
import { checkDraft, deleteInDrive } from './deleting'
import type { useDriveFolder } from './driveFolder'
import type { useDriveRequests } from './driveRequests'
import type { Workspace } from './driveWorkspace'

export const staysDuringSave = 'It can’t be deleted while a Breakdown is being saved to Google Drive.'

/** Rights as last listed. Drive decides again when an action runs. */
export function hiddenActions({ capabilities }: DriveFile, movable: boolean) {
  return [
    ...(capabilities?.canEdit ? [] : ['open'] as const),
    ...(capabilities?.canEdit && capabilities.canTrash ? [] : ['delete'] as const),
    ...(movable ? [] : ['move'] as const),
  ]
}

/** What the menu of a tile in a Drive library does. Each action asks Drive for the current file and rights first. */
export function useDriveTileActions(target: Workspace, { run, change }: ReturnType<typeof useDriveRequests>, folder: ReturnType<typeof useDriveFolder>, page: {
  signal: AbortSignal
  startMove(file: DriveFile): void
  /** It is among the tiles that the search shows. */
  matches(file: DriveFile): boolean
  /** A duplicate can have been left as a draft. */
  duplicated(): void
  /** The tile that had the focus can be gone. */
  settled(): Promise<void>
}) {
  const router = useRouter()
  const { signal } = page
  const sharing = shallowRef<{ file: DriveFile; video?: DriveReference }>()
  const copying = shallowRef<DriveFile>()
  // A tile has no Picker choice or link to take a Video's key from, only the Breakdown.
  const videoKeys = { picked: [] }

  /** What the tile shows. A fresh read replaces it. */
  const shownVersion = (file: DriveFile) => target.documents.revision(file.id) ?? file.sha256Checksum

  async function act(action: BreakdownAction, listed: DriveFile, from?: 'shared') {
    const file = withKey(listed, target.known.get(listed.id))
    const visit = (screen?: 'edit' | 'print') => router.push({ name: 'drive', params: { fileId: file.id, screen }, query: { ...(from && { from }) } })
    if (action === 'open') return visit('edit')
    if (action === 'view') return visit()
    if (action === 'print') return visit('print')
    if (action === 'move') return page.startMove(listed)
    if (action === 'delete') {
      const seen = shownVersion(file)
      await change(listed, through => removeDocument(through, listed, seen))
      return page.settled()
    }
    await run(async () => {
      if (action === 'duplicate' && file.ownedByMe) {
        await duplicateInDrive(target, file, signal)
        if (signal.aborted) return
        folder.update()
        return page.duplicated()
      }
      checkDraft(target, file)
      if (action === 'duplicate') {
        copying.value = file
        return
      }
      const current = await target.documents.read(file, true)
      signal.throwIfAborted()
      if (action === 'export') downloadBreakdown(current.breakdown)
      else if (action === 'share') sharing.value = { file: current.file, video: videoReference(current.breakdown, videoKeys) }
    }, { about: itemName(file) })
    await page.settled()
  }
  /** Delete a Breakdown if Drive still has the version that the user saw. */
  async function removeDocument(through: Workspace, listed: DriveFile, seen: string | undefined) {
    const file = withKey(listed, target.known.get(listed.id))
    checkDraft(target, file)
    const current = await target.documents.read(file, true).catch(cause => {
      // Nobody can read it, but it can be deleted. Its checksum is compared with Drive's before that.
      if (cause instanceof DamagedDocument) return undefined
      throw cause
    })
    signal.throwIfAborted()
    if (current && (!seen || seen !== current.file.sha256Checksum)) {
      throw new UserFacingError('“' + file.name + '” changed in Drive since this page loaded it, so it was not deleted. '
        + (page.matches(listed) ? 'Its tile is up to date now. Check it, then delete it again.'
          : 'It no longer matches your search. Clear the search to check it.'))
    }
    await remove(through, current?.file ?? { ...file, sha256Checksum: seen })
  }
  /** A folder or a file that isn't a Breakdown. */
  async function remove(through: Workspace, file: DriveFile) {
    await deleteInDrive(through, file, signal)
    folder.removed(file.id)
  }
  return {
    sharing, copying, videoKeys, shownVersion, act, remove, removeDocument,
    async removeListed(file: DriveFile) {
      await change(file, through => remove(through, file))
      await page.settled()
    },
  }
}
