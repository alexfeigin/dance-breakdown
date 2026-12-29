import type { Ref } from 'vue'
import type { Breakdown, DriveReference } from '../lib/breakdown/types'
import { isPassing } from '../lib/drive/driveErrors'
import { itemName } from '../lib/drive/driveLibrary'
import { changeVideo, chosenVideo, type NewVideo } from '../lib/drive/driveVideoChoice'
import { leasedWorkspace, trackWrites } from '../lib/drive/editLease'
import type { VideoWork } from '../lib/drive/workState'
import { clone } from '../lib/clone'
import { explain } from '../lib/userFacingError'
import { about } from '../lib/wording'
import { untilAny } from '../lib/signals'
import { ask } from './confirmation'
import { offerUnusedVideo } from './deleting'
import type { driveEdits } from './driveEdits'
import { carryOut, type Ending } from './driveWork'
import type { Workspace } from './driveWorkspace'
import { during, tell } from './messages'
import { tellVideoWaits, videoWork } from './uploadVideo'

/** Gives the Drive Breakdown on a page another Video, or none. Returns what to do with the user's choice. */
export function useDriveVideoChange(page: {
  fileId: string
  edits: ReturnType<typeof driveEdits>
  workspace: Readonly<Ref<Workspace | undefined>>
  linked: Readonly<Ref<DriveReference | undefined | null>>
  /** Something else already runs, or the edits here belong to another account. */
  blocked(): boolean
  /** Nothing else on the page can be used during this work. */
  manage(work: () => Promise<void>): Promise<void>
  leased(signal: AbortSignal): AbortSignal
  lifetime: AbortSignal
  fail(message: string): void
  /** The Breakdown on the page has another Video now. */
  replaced(): void
  /** People who can open the Breakdown may not be able to play its new Video. */
  shareAgain(): void
}) {
  const { sync, editing } = page.edits
  const { breakdown, file: documentFile, editable, dirty, saving, absent } = sync

  /** A file takes long to upload, so that also goes on after a reload. */
  async function uploading<T>(target: Workspace, id: string, from: Breakdown, file: File, run: Parameters<typeof carryOut<T, VideoWork>>[2]['run']): Promise<Ending<T>> {
    const ending = await carryOut(target, videoWork(target, { id, resourceKey: documentFile.value?.resourceKey }, from, file),
      { text: () => 'Uploading Video…', cancel: 'Cancel upload', file, until: editing.lease.value?.signal, run })
    const say = (text: string) => tell(about(from.title || file.name, text), { tone: 'warning', signal: target.accountSignal })
    if (ending.state === 'busy') say('A Video is already being uploaded for this Breakdown. Wait for it, or cancel it first.')
    if (ending.state === 'stopped') say('The Video change was stopped. If its upload had finished, the Video is in your Videos folder, and the Breakdown may use it already.')
    return ending
  }
  /** The Video of a new Breakdown is an edit like any other, so the first save has it. */
  async function changeNew(action: NewVideo | 'picker') {
    const target = page.workspace.value
    if (!target || !editable.value || saving.value || page.blocked()) return
    const signal = page.leased(untilAny(target.signal, page.lifetime))
    await page.manage(async () => {
      try {
        const choice = action === 'picker' ? (await target.pick(signal))[0] : action
        if (action === 'picker' && !choice) return
        let video: Breakdown['video']
        if (choice instanceof File) {
          const ending = await uploading(target, page.fileId, breakdown.value!, choice, (_, tools) => chosenVideo(target, choice, tools.signal, tools.report))
          if (ending.state === 'failed') throw ending.cause
          if (ending.state !== 'done') return
          // Without its page, the unsaved Breakdown can't take the Video.
          if (page.lifetime.aborted) return tellVideoWaits(target, videoWork(target, { id: page.fileId }, breakdown.value!, choice))
          video = ending.value
        } else video = await during('Adding the Video…', report => chosenVideo(target, choice, signal, report), { signal: target.accountSignal })
        signal.throwIfAborted()
        breakdown.value!.video = video
        page.replaced()
      } catch (cause) {
        if (!signal.aborted) page.fail(explain(cause) ?? 'Could not add the Video. Try again.')
        else if (!target.signal.aborted) tell('The Video was not added. ' + (explain(cause) ?? 'Try again.'), { tone: 'error', signal: target.accountSignal })
      }
    })
  }
  async function change(action: NewVideo | 'picker') {
    const file = documentFile.value
    const target = page.workspace.value && leasedWorkspace(page.workspace.value, editing.lease.value)
    if (absent.value) return changeNew(action)
    if (!target || !file || !editable.value || dirty.value || saving.value || page.blocked()) return
    const asking = page.leased(untilAny(target.signal, page.lifetime))
    const signal = page.leased(target.signal)
    sync.invalidateRead()
    const original = clone(breakdown.value!)
    const old = original.video
    const { workspace: through, sent } = trackWrites(target)
    let saved = false
    await page.manage(async () => {
      try {
        const choice = action === 'picker' ? (await target.pick(asking))[0] : action
        if (action === 'picker' && !choice) return
        const label = choice ? 'Save Video' : 'Detach Video'
        const description = 'Save this change to “' + file.name + '”? Cuts and notes stay in place. Video access is unchanged.'
        if (!await ask({ title: label + '?', message: description, action: label }, asking)) return
        let result
        if (choice instanceof File) {
          const ending = await uploading(target, file.id, original, choice, (_, tools) => changeVideo(through, file, original, choice, tools.signal, tools.report))
          if (ending.state === 'failed') throw ending.cause
          if (ending.state !== 'done') return
          result = ending.value
        } else result = await during('Updating Breakdown…', report => changeVideo(through, file, original, choice, signal, report), { signal: target.accountSignal })
        saved = true
        signal.throwIfAborted()
        target.documents.remember(result.file, result.breakdown)
        if (page.lifetime.aborted) return void tell(about(itemName(file), 'Video change saved.'), { signal: target.accountSignal })
        sync.accept(result)
        page.replaced()
        const now = page.linked.value
        const problem = old?.kind === 'drive' && now?.id !== old.id
          ? await during('Checking what else uses the previous Video…', () => offerUnusedVideo(target, old, signal), { signal: target.accountSignal }) : undefined
        tell(about(itemName(file), 'Video change saved.' + (problem ? ' ' + problem : '')), { tone: problem ? 'warning' : 'info', signal: target.accountSignal })
        if (page.linked.value && (old?.kind !== 'drive' || old.id !== page.linked.value.id)
          && documentFile.value?.shared && !signal.aborted) page.shareAgain()
      } catch (cause) {
        if (signal.aborted && (saved || !sent())) return
        // Drive can have done it even if it answered that it couldn't.
        const unknown = signal.aborted || (sent() && isPassing(cause))
        tell(about(itemName(file), (!unknown && explain(cause)) || 'The Video change is not confirmed. Check Drive before retrying.'),
          { tone: 'error', signal: target.accountSignal })
      }
    })
  }
  return (action: NewVideo | 'picker') => editing.claim(() => change(action))
}
