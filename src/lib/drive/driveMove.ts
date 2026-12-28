import type { Drive, DriveFile, Permission } from './drive'
import { DriveError } from './driveErrors'
import { checkPath } from './driveLibrary'
import { type AddedAccess, audience, inherited, removeAccess, restoreAccess, sameAudience, widened } from './driveSharing'

/**
 * Describes how a move changes inherited access, or returns nothing. Owners may
 * move shared items: this informs and never blocks.
 */
export function accessChange(source: readonly DriveFile[], destination: readonly DriveFile[], ownedByMe: boolean) {
  const shared = (path: readonly DriveFile[], other: readonly DriveFile[]) => path
    .filter(folder => folder.shared && !other.some(item => item.id === folder.id)).map(folder => '“' + folder.name + '”')
  const leaving = shared(source, destination)
  const joining = shared(destination, source)
  return [
    leaving.length && (ownedByMe
      ? 'We’ll try to keep access for people who use this item through ' + leaving.join(', ') + '. We’ll flag any access we can’t confirm.'
      : 'People with access to ' + leaving.join(', ') + ' may lose access to this item.'),
    joining.length && 'People with access to ' + joining.join(', ') + ' will gain access to it.',
  ].filter(Boolean).join(' ')
}

export interface Moved {
  file: DriveFile
  /** Both paths as they were at the move. */
  from: DriveFile[]
  to: DriveFile[]
  /** Who could open the old folder, unless that couldn't be read. */
  audience?: Permission[]
  /** Direct access the move gave to people who had it through the old folder. */
  added: AddedAccess[]
  /** The item moved, but this didn't go with it. */
  problem?: string
}

/**
 * Move an item within its library. `confirm` is asked if that changes who can open it, by the sharing Drive has
 * right now, and again if that changed while the question was open. Returns nothing if the answer is no.
 */
export async function moveItem(
  drive: Drive, source: readonly DriveFile[], item: DriveFile, destination: readonly DriveFile[], signal: AbortSignal,
  confirm: (change: string) => Promise<boolean>,
  /** Called before a move that also has to keep people's access. If it is cut off, the user must hear of that. */
  begin: () => Promise<unknown> = async () => {},
): Promise<Moved | undefined> {
  let agreed = ''
  for (;;) {
    const from = await checkPath(drive, source, signal)
    const to = await checkPath(drive, destination, signal)
    const [oldFolder, folder] = [from.at(-1)!, to.at(-1)!]
    const current = await drive.metadata(item, signal)
    if (from[0].id !== to[0].id || to.some(({ id }) => id === item.id)
      || oldFolder.id === folder.id || !current.parents?.includes(oldFolder.id)) {
      throw new DriveError('Choose another destination in this library. Refresh if the item moved.')
    }
    // Shared folders are allowed. Drive itself refuses a move the user cannot make.
    if (!folder.capabilities?.canAddChildren) throw new DriveError('Choose a writable destination.')
    const people = oldFolder.shared ? await audience(drive, oldFolder, signal) : []
    const same = !!oldFolder.shared && !!folder.shared && sameAudience(people, await audience(drive, folder, signal))
    const change = same ? '' : accessChange(from, to, !!current.ownedByMe)
    signal.throwIfAborted()
    if (change && change !== agreed) {
      if (!await confirm(change)) return
      agreed = change
      continue
    }
    const move = async () => ({ file: await drive.update(current, { addParents: folder.id, removeParents: oldFolder.id }, signal), from, to, audience: people })
    const leaving = same ? [] : from.filter(({ id, shared }) => shared && !to.some(next => next.id === id))
    if (!current.ownedByMe || !leaving.length) return { ...await move(), added: [] }
    const previous = await inherited(drive, leaving, current, signal).catch(() => undefined)
    await begin()
    signal.throwIfAborted()
    const moved = await move()
    if (!previous) return { ...moved, added: [], problem: 'Moved. Could not check inherited access. Review permissions in Drive.' }
    const { added, failed } = await restoreAccess(drive, moved.file, previous, signal)
    return {
      ...moved, added,
      problem: failed.length ? 'Moved. Could not confirm continued access. Check Drive for ' + failed.join(', ') + '.' : undefined,
    }
  }
}

/** Put a moved item back, and take back the access that the move added. Changes nothing if it moved on since, or if others could now see it there. */
export async function undoMove(drive: Drive, { file, from, to, audience: before, added }: Moved, signal: AbortSignal) {
  const back = await checkPath(drive, from, signal)
  const current = await drive.metadata(file, signal)
  const [folder, left] = [back.at(-1)!, to.at(-1)!]
  if (!current.parents?.includes(left.id)) throw new DriveError('It was moved again since, so nothing was changed.')
  if (folder.shared) {
    const now = await audience(drive, folder, signal)
    if (!before || !now) throw new DriveError('Could not check who can open “' + folder.name + '”, so nothing was changed. Use Move to folder instead.')
    if (widened(before, now)) throw new DriveError('“' + folder.name + '” was shared with more people since, so nothing was changed. Use Move to folder instead.')
  }
  if (!folder.capabilities?.canAddChildren) throw new DriveError('You can’t add to “' + folder.name + '” any more, so nothing was changed.')
  signal.throwIfAborted()
  const restored = await drive.update(current, { addParents: folder.id, removeParents: left.id }, signal)
  const failed = await removeAccess(drive, restored, added, signal)
  return {
    file: restored,
    problem: failed.length ? 'It is back in its folder. Could not take back the access that the move added. Check Drive for ' + failed.join(', ') + '.' : undefined,
  }
}
