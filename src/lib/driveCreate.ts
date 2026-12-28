import type { ConnectedWorkspace, DriveFile } from './drive'
import { DriveError, AccessLost, GrantExpired } from './driveErrors'
import { documentFile, fileName, openDocument } from './driveDocuments'
import { peekDraft, type NewDocument } from './driveDraft'
import { isPrivate } from './driveFolders'
import { createClaimed, outcomeOf } from './driveOnce'
import { checkPath, usableVideo, withKey } from './driveLibrary'
import { makeBreakdown } from './seed'
import { DEFAULT_TITLE, isNamed } from './slug'
import type { Breakdown, DriveReference } from './types'

/*
 * **Create** in the Drive section, or for a Video. It only reserves an ID and opens the editor.
 * The document is created by the first save that has something to keep. It is the only write that may
 * put a new document in a shared folder, once the user agreed.
 */

type Library = Pick<ConnectedWorkspace, 'drive' | 'account' | 'signal'>
export type ConfirmShared = (folder: DriveFile) => Promise<boolean>
export interface Created {
  file: DriveFile; breakdown: Breakdown
  /** The folders it is in. */
  path: DriveFile[]
  /** The folder was shared after the last check, so others may see it without the user having agreed. */
  exposed: boolean
  /** An earlier try had created it, and it was changed since. */
  changed?: boolean
}

// As they were when they began, by account and ID, while the page is open. Input is in the draft.
const begun = new Map<string, { doc: NewDocument; breakdown: Breakdown }>()
const keyOf = (account: string, id: string) => JSON.stringify([account, id])

/** The folders as they are now, after the user agreed to each shared one. Nothing if they didn't. */
async function checkFolders({ drive }: Library, doc: Pick<NewDocument, 'path' | 'agreed'>, signal: AbortSignal, confirmShared: ConfirmShared) {
  // Checked again after each answer, so the last check comes right before the document is sent.
  for (;;) {
    const path = await checkPath(drive, doc.path, signal).catch(cause => {
      if (cause instanceof AccessLost && !(cause instanceof GrantExpired)) {
        throw new DriveError('The folder “' + doc.path.at(-1)!.name + '” is missing or inaccessible. Check it in Drive, then retry.')
      }
      throw cause
    })
    if (!path.at(-1)!.capabilities?.canAddChildren) throw new DriveError('You can’t add a Breakdown to this folder. Refresh Drive.')
    // A folder can be reported as private for a while after the one around it was shared.
    const shared = [...path].reverse().find(folder => !isPrivate(folder))
    if (!shared || doc.agreed.includes(shared.id)) return { path, agreed: !!shared }
    if (!await confirmShared(shared)) return
    signal.throwIfAborted()
    doc.agreed.push(shared.id)
  }
}

/** An ID for a new Breakdown in the last folder of `path`. Nothing if the user declines, because other people can see that folder. */
export async function reserveDocument(library: Library, path: Array<DriveReference & { name: string }>, confirmShared: ConfirmShared, video?: string) {
  const { drive, signal } = library
  const doc: NewDocument = { id: '', path: path.map(({ id, name, resourceKey }) => ({ id, name, resourceKey })), agreed: [], hashes: [], video }
  if (!await checkFolders(library, doc, signal, confirmShared)) return
  doc.id = await drive.reserve(signal)
  signal.throwIfAborted()
  return doc
}

/** Begin a Breakdown, without creating anything in Drive. Resolves to the reserved ID, or to nothing if the user declines. */
export async function beginDocument(library: Library, path: DriveFile[], confirmShared: ConfirmShared, video?: DriveReference) {
  const { drive, account, signal } = library
  const current = video && await drive.metadata(video, signal)
  const usable = current && withKey(usableVideo(current,
    'Drive no longer lets you download “' + current.name + '”, so it can’t be used for a new Breakdown. Ask its owner for access.'), video)
  const doc = await reserveDocument(library, path, confirmShared, usable?.id)
  if (!doc) return
  begun.set(keyOf(account.permissionId, doc.id), {
    doc, breakdown: makeBreakdown({ title: DEFAULT_TITLE, video: usable && { kind: 'drive', id: usable.id, resourceKey: usable.resourceKey } }),
  })
  return doc.id
}

/** A Breakdown that isn't known to be in Drive yet, from this page or from a draft in this browser. */
export function newDocument(account: string, id: string) {
  const here = begun.get(keyOf(account, id))
  let stored: NewDocument | undefined
  try {
    stored = peekDraft(account, id).create
  } catch { /* Opening it says that the draft can't be read. */ }
  const doc = stored ?? here?.doc
  if (!doc) return
  const file: DriveFile = {
    id, name: fileName(DEFAULT_TITLE), mimeType: 'application/json', ownedByMe: true, parents: [doc.path.at(-1)!.id],
    capabilities: { canEdit: true, canDownload: true },
  }
  return { doc, file, breakdown: structuredClone(here?.breakdown ?? makeBreakdown({ title: DEFAULT_TITLE })) }
}
export const finishDocument = (account: string, id: string) => { begun.delete(keyOf(account, id)) }

/** Whether the user entered anything. The title it starts with and the Video it began with don't count. */
export function hasInput({ title, description, song, bpm, video, patterns: segments }: Breakdown, doc: NewDocument) {
  return isNamed(title) || !!description.trim() || !!song.trim() || bpm !== null || !!segments.length
    || (video?.kind === 'drive' ? video.id : undefined) !== doc.video
}

/**
 * Create the document, named by its title. `beforeSend` must store the checksum with the draft: a later try then
 * recognizes what an earlier one created. Resolves to nothing if the user doesn't agree to a shared folder.
 */
export async function createDocument(
  library: Library, doc: NewDocument, breakdown: Breakdown, confirmShared: ConfirmShared, beforeSend: (hash: string) => void,
): Promise<Created | undefined> {
  const { drive, signal } = library
  const earlier = await outcomeOf(drive, doc, signal)
  if (earlier.state === 'trashed') throw new DriveError('This Breakdown is in Google Drive’s trash. Restore it there, then retry.')
  if (earlier.file) {
    const { file, breakdown: landed } = await openDocument(drive, earlier.file, signal)
    return {
      file, breakdown: landed, path: await checkPath(drive, doc.path, signal).catch(() => []),
      exposed: file.shared !== false && !doc.agreed.length, changed: !doc.hashes.includes(file.sha256Checksum!),
    }
  }
  const { data, hash, name } = await documentFile(breakdown)
  const folders = await checkFolders(library, doc, signal, confirmShared)
  if (!folders) return
  signal.throwIfAborted()
  beforeSend(hash)
  const { path, agreed } = folders
  const file = await createClaimed(drive, doc, hash, signal, () => drive.upload({ id: doc.id, create: { name, parent: path.at(-1)!.id }, data }, signal))
  return { file, breakdown, path, exposed: file.shared !== false && !agreed }
}
