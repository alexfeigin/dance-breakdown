import { vi } from 'vitest'
import type { ConnectedWorkspace } from '../drive'
import { copyRevision, copyToDrive, readCopySource, type CopySource, type VideoChoice } from '../driveCopy'
import { findDestination } from '../driveFolders'
import { saveLocal } from '../driveSave'
import type { Breakdown } from '../types'
import { keepWork, loadWork, type CopyWork, type SaveWork } from '../workStore'

/** Save or copy as the app does, with what an earlier try left behind. A try that succeeds leaves its record too. */
export async function saveWork(target: ConnectedWorkspace, { id, title, folder, video }: Breakdown, destination?: SaveWork['destination']): Promise<SaveWork> {
  const which = { kind: 'save', account: target.account.permissionId, of: id } as const
  return {
    ...await loadWork(which), ...which, going: true, at: Date.now(), title,
    file: video?.kind === 'local' ? { name: video.fileName, size: 0, lastModified: 0 } : undefined,
    destination: destination ?? await findDestination(target, folder ?? [], [], target.signal),
  }
}
export async function save(target: ConnectedWorkspace, breakdown: Breakdown, file?: File, signal = target.signal, destination?: SaveWork['destination']) {
  const work = await saveWork(target, breakdown, destination)
  return saveLocal(target, work, () => breakdown, file, () => keepWork(work), signal, vi.fn())
}
export async function copy(target: ConnectedWorkspace, source: CopySource, choice: VideoChoice, signal = target.signal) {
  const which = { kind: 'copy', account: target.account.permissionId, of: source.file.id } as const
  const work: CopyWork = { at: Date.now(), ids: {}, ...await loadWork(which), ...which, going: true, choice, source: source.file, agreed: await copyRevision(source, choice) }
  return copyToDrive(target, source, work, () => keepWork(work), signal, vi.fn())
}
/** The app goes on with the copy by itself, from what it stored. */
export async function resumeCopy(target: ConnectedWorkspace, id: string) {
  const work = (await loadWork({ kind: 'copy', account: target.account.permissionId, of: id }))!
  return copyToDrive(target, await readCopySource(target.drive, work.source, target.signal), work, () => keepWork(work), target.signal, vi.fn())
}
