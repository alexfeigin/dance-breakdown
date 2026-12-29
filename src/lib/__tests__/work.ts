import { vi } from 'vitest'
import type { ConnectedWorkspace } from '../drive/drive'
import { copyToDrive, copyWork, readCopySource, type CopySource, type VideoChoice } from '../drive/driveCopy'
import { findDestination } from '../drive/driveFolders'
import { saveLocal, saveWork } from '../drive/driveSave'
import type { Breakdown } from '../breakdown/types'
import type { SaveWork } from '../drive/workState'
import { beginWork, keepWork, loadWork } from '../drive/workStore'
import { forgetEarlier } from '../drive/driveErrors'

/*
 * Saves and copies without a page. What an earlier try left is chosen by the app's own code. One that succeeds leaves its record too.
 */
const orForget = <T>(work: Promise<T>) => work.catch(async cause => { await forgetEarlier(cause); throw cause })

/** The user asks for it, so its Video is open. */
export async function save(target: ConnectedWorkspace, breakdown: Breakdown, file?: File, signal = target.signal, destination?: SaveWork['destination']) {
  const work = saveWork(target, breakdown, destination ?? await findDestination(target, breakdown.folder ?? [], [], target.signal), file)
  await beginWork(work)
  return orForget(saveLocal(target, work, () => breakdown, file, () => keepWork(work), signal, vi.fn()))
}
/** The app goes on with it by itself. `file` is the one it kept, if it could. */
export async function resumeSave(target: ConnectedWorkspace, breakdown: Breakdown, file?: File) {
  const work = (await loadWork({ kind: 'save', account: target.account.permissionId, of: breakdown.id }))!
  return saveLocal(target, work, () => breakdown, file, () => keepWork(work), target.signal, vi.fn())
}
export async function copy(target: ConnectedWorkspace, source: CopySource, choice: VideoChoice, signal = target.signal) {
  const work = await copyWork(target, source, choice)
  await beginWork(work)
  return orForget(copyToDrive(target, source, work, () => keepWork(work), signal, vi.fn()))
}
/** The app goes on with it by itself. */
export async function resumeCopy(target: ConnectedWorkspace, id: string) {
  const work = (await loadWork({ kind: 'copy', account: target.account.permissionId, of: id }))!
  const source = await readCopySource(target.drive, work.source, target.signal, undefined, { picked: work.linked ? [work.linked] : [] })
  return copyToDrive(target, source, work, () => keepWork(work), target.signal, vi.fn())
}
