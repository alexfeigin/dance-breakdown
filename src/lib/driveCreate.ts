import { DriveError, type ConnectedWorkspace, type DriveFile } from './drive'
import { confirmed, documentFile } from './driveDocuments'
import { isPrivate } from './driveFolders'
import { checkPath, usableVideo, withKey } from './driveLibrary'
import { MissingFile, TrashedFile } from './fileTransfers'
import { makeBreakdown } from './seed'
import { DEFAULT_TITLE } from './slug'
import type { Breakdown, DriveReference } from './types'

/*
 * **Create** in the Drive section: a new, untitled Breakdown in the open folder, or one for
 * a Video, which it then references from the start. It is the only write that may put a new document in a shared folder, once the user agreed.
 */

type Library = Pick<ConnectedWorkspace, 'drive' | 'account' | 'signal'>
type ConfirmShared = (folder: DriveFile) => Promise<boolean>
interface Created {
  file: DriveFile; plan: Breakdown; path: DriveFile[]
  /** The folder was shared after the last check. The user must learn that before writing anything in the document. */
  exposed: boolean
}
/** Drive was asked to create this, and hasn't confirmed it. */
interface Unconfirmed {
  id: string; plan: Breakdown; hash: string
  /** The user agreed that other people can see it. */
  agreed?: boolean
}

// By account, folder and Video, for as long as the page is open. This alone decides whether Create
// goes on with an earlier document, so it outlives the library on screen and the connection.
const unconfirmed = new Map<string, Unconfirmed>()
// Leaving the page doesn't stop a request. Create, clicked again after coming back, waits for the same one.
// That click also brings its own `confirmShared`: the page that asked first can't show the notice any more.
const running = new Map<string, { request: Promise<Created | undefined>; confirmShared: ConfirmShared }>()

/** What became of an earlier try. Nothing when it can't be continued, because the user already did something with it. */
async function resume({ drive, signal }: Library, slot: string, folder: DriveFile) {
  const entry = unconfirmed.get(slot)
  if (!entry) return
  try {
    const file = await drive.metadata({ id: entry.id }, signal)
    if (!file.sha256Checksum) throw new DriveError('Drive can’t confirm the new Breakdown yet. Try again later.')
    if (file.sha256Checksum === entry.hash && file.parents?.includes(folder.id) && !file.viewedByMeTime) return { entry, file }
  } catch (cause) {
    // It may still arrive. The same ID can't create a second file.
    if (cause instanceof MissingFile) return { entry }
    if (!(cause instanceof TrashedFile)) throw cause
  }
  unconfirmed.delete(slot)
}

const isExposed = (file: DriveFile, agreed = false) => !agreed && file.shared !== false

async function create(library: Library, path: DriveFile[], slot: string, confirmShared: ConfirmShared, video?: DriveReference): Promise<Created | undefined> {
  const { drive, signal } = library
  const earlier = await resume(library, slot, path.at(-1)!)
  if (earlier?.file) {
    unconfirmed.delete(slot)
    return { file: earlier.file, plan: earlier.entry.plan, path, exposed: isExposed(earlier.file, earlier.entry.agreed) }
  }
  // The tile can be out of date. Also checked when an earlier document is sent again.
  const current = video && await drive.metadata(video, signal)
  const usable = current && withKey(usableVideo(current,
    'Drive no longer lets you download “' + current.name + '”, so it can’t be used for a new Breakdown. Ask its owner for access.'), video)
  let entry = earlier?.entry
  if (!entry) {
    const plan = makeBreakdown({ title: DEFAULT_TITLE, video: usable && { kind: 'drive', id: usable.id, resourceKey: usable.resourceKey } })
    entry = { id: await drive.reserve(signal), plan, hash: (await documentFile(plan)).hash }
  }
  const { data, name } = await documentFile(entry.plan)
  const agreed = new Set<string>()
  let folders: DriveFile[]
  let shared: DriveFile | undefined
  // Checked again after each answer, so the last check comes right before the document is sent.
  for (;;) {
    folders = await checkPath(drive, path, signal)
    if (!folders.at(-1)!.capabilities?.canAddChildren) throw new DriveError('You can’t add a Breakdown to this folder. Refresh Drive.')
    // A folder can be reported as private for a while after the one around it was shared.
    shared = [...folders].reverse().find(folder => !isPrivate(folder))
    if (!shared || agreed.has(shared.id)) break
    if (!await confirmShared(shared)) return
    agreed.add(shared.id)
  }
  const folder = folders.at(-1)!
  entry.agreed = !!shared
  unconfirmed.set(slot, entry)
  const file = confirmed(await drive.upload({ id: entry.id, create: { name, parent: folder.id }, data }, signal), entry.id, entry.hash)
  unconfirmed.delete(slot)
  return { file, plan: entry.plan, path: folders, exposed: isExposed(file, entry.agreed) }
}

/**
 * Create a Breakdown in the last folder of `path`. `confirmShared` is asked before anything is
 * created where other people can see it, naming the folder that is shared. Resolves to nothing if it declines.
 * After an unconfirmed try in the same folder, with the same `video`, this finds or finishes that document.
 */
export function createInDrive(library: Library, path: DriveFile[], confirmShared: ConfirmShared, video?: DriveReference) {
  const slot = JSON.stringify([library.account.permissionId, path.at(-1)!.id, video?.id])
  const current = running.get(slot)
  if (current) {
    current.confirmShared = confirmShared
    return current.request
  }
  const asked = { confirmShared }
  const request = create(library, path, slot, folder => asked.confirmShared(folder), video).finally(() => running.delete(slot))
  running.set(slot, Object.assign(asked, { request }))
  return request
}
