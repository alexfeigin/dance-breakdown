import type { DriveFile } from '../lib/drive/drive'
import { CopySourceChanged, copyToDrive, readCopySource, type CopySource } from '../lib/drive/driveCopy'
import { EarlierFileFound } from '../lib/drive/driveOnce'
import { explain } from '../lib/userFacingError'
import { about } from '../lib/wording'
import type { CopyWork } from '../lib/drive/workStore'
import { itemName } from './deleting'
import type { Workspace } from './drive'
import { carryOut } from './driveWork'
import { tell } from './messages'

/**
 * Make the copy, or go on with it after a fault, and say what came of it. `open` shows it. `settled`: the user has
 * nothing left to decide. Otherwise `cause` is why it failed.
 */
export async function carryOutCopy(
  target: Workspace, work: CopyWork, open: (file: DriveFile) => Promise<unknown>, from?: CopySource, stop?: AbortController,
): Promise<{ settled: boolean; cause?: unknown }> {
  const { accountSignal } = target
  let source = from
  const ending = await carryOut(target, work, {
    text: () => from ? 'Saving a copy…' : 'Going on with saving a copy…', cancel: 'Cancel copy', continued: !from, stop,
    async run(work, { keep, signal, report }) {
      source ??= await readCopySource(target.drive, work.source, signal, undefined, { picked: work.linked ? [work.linked] : [] })
      const result = await copyToDrive(target, source, work, keep, signal, report)
      if (!target.signal.aborted) {
        target.documents.remember(result.file, result.breakdown)
        if (result.elsewhere) target.selected(result.file)
        else target.added(result.file)
      }
      return result
    },
  })
  const name = source ? itemName(source.file) : 'Copy'
  switch (ending.state) {
    case 'done': {
      const { file, elsewhere, videoElsewhere } = ending.value
      const shared = work.choice === 'reuse' && !source!.video?.ownedByMe
      tell('Copy saved to ' + (target.account.emailAddress || target.account.displayName || 'the connected account') + '.'
        + (elsewhere ? ' It is in another folder, from an earlier try.' : '')
        + (shared ? ' It still depends on someone else’s Video.'
          : work.choice === 'copy' ? ' Its own Video is in ' + (videoElsewhere ? 'another folder in your Drive.' : 'your Videos folder.') : ''),
      { signal: accountSignal, actions: [{ label: 'Open copy', run: () => open(file) }] })
      return { settled: true }
    }
    case 'gone':
    case 'waiting': return { settled: true }
    case 'busy':
      tell(about(name, 'Another tab is already saving a copy of it.'), { signal: accountSignal })
      return { settled: true }
    case 'stopped':
      tell(about(name, 'Copy stopped. Drive may have finished part of it. Saving again continues the same copy.'), { tone: 'warning', signal: accountSignal })
      return { settled: false }
    case 'failed': {
      const { cause } = ending
      if (cause instanceof EarlierFileFound && !target.signal.aborted && cause.file.parents?.includes(target.breakdowns.id)) target.added(cause.file)
      tell(about(name, cause instanceof CopySourceChanged && !from
        ? 'The copy was not finished, because the Breakdown or its Video changed in Drive. Save a copy again.'
        : explain(cause) ?? 'Copy not confirmed. Drive may have finished part of it. Saving again continues the same copy.'),
      { tone: 'error', signal: accountSignal })
      return { settled: false, cause }
    }
  }
}
