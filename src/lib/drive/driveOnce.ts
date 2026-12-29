import type { Drive, DriveFile } from './drive'
import { AlreadyCreated, DriveError, MissingFile, NotConfirmedYet, TrashedFile } from './driveErrors'
import type { DriveReference } from '../breakdown/types'

/*
 * The one way to create a file in Drive. An answer can get lost, so a claim is kept before anything is sent. The next
 * try looks for what the claim names, and Drive refuses a second file with the same ID.
 */

/** A file that Drive was asked for, or is about to be. Whoever creates it keeps this where a retry finds it. */
export interface Claim {
  /** Reserved for it. Nothing else can get this ID. */
  id: string
  /** Checksums of everything sent to it. */
  hashes: string[]
}

/** What became of a claim. `sent`: the file holds what was sent. `changed`: it holds something else by now. */
export type Outcome = { state: 'unclaimed' | 'missing' | 'trashed'; file?: undefined } | { state: 'sent' | 'changed'; file: DriveFile }

/** Whether a file still holds something of what was sent, although its checksum is another one. Without it, any other checksum is a change. */
export type Holds = (file: DriveFile, sent: readonly string[]) => Promise<boolean>

/** Rejects while Drive can't tell. Then nothing may be sent. */
export async function outcomeOf(drive: Drive, claim: Claim & DriveReference | undefined, signal: AbortSignal, holds?: Holds): Promise<Outcome> {
  if (!claim?.hashes.length) return { state: 'unclaimed' }
  try {
    const file = await drive.metadata({ id: claim.id }, signal)
    if (!file.sha256Checksum) throw new NotConfirmedYet(file.name)
    const sent = claim.hashes.includes(file.sha256Checksum) || await holds?.(file, claim.hashes)
    return { state: sent ? 'sent' : 'changed', file: { ...file } }
  } catch (cause) {
    if (cause instanceof MissingFile) return { state: 'missing' }
    if (cause instanceof TrashedFile) return { state: 'trashed' }
    throw cause
  }
}

export function confirmed(file: DriveFile, id: string, hash: string) {
  if (file.id === id && !file.trashed && !file.sha256Checksum) throw new NotConfirmedYet(file.name)
  if (file.id !== id || file.trashed || file.sha256Checksum !== hash) {
    throw new DriveError('Could not confirm this revision. Check Drive before retrying.')
  }
  return file
}

/** Ask Drive for the file of a claim that was kept already. If an earlier request arrived after all, that is the file. */
export async function createClaimed(drive: Drive, claim: Claim, hash: string, signal: AbortSignal, create: () => Promise<DriveFile>) {
  const file = await create().catch(async cause => {
    if (!(cause instanceof AlreadyCreated)) throw cause
    // Deleted since, so this ID can't be used any more.
    return drive.metadata({ id: claim.id }, signal).catch(now => { throw now instanceof MissingFile || now instanceof TrashedFile ? cause : now })
  })
  return confirmed(file, claim.id, hash)
}

/**
 * An earlier try did reach Drive, but its file is no longer only what was sent, for this account alone. It is named to
 * the user and left alone. The claim ends once the work is stopped, so trying again makes a new file.
 */
export class EarlierFileFound extends DriveError {
  constructor(readonly file: DriveFile, readonly forget: () => Promise<unknown>, changed = false, note = '') {
    super('“' + file.name + '” is already in your Drive'
      + (file.shared !== false ? ', but it is now shared. Check who can see it there.' : changed ? ', and was changed there since.' : ' from an earlier try.')
      + note + ' It was kept. Save again to make a new private file.')
  }
}

export interface Creation {
  drive: Drive
  claim?: Claim
  /** A retry must be able to find the claim, so nothing is sent before this is done. */
  keep: (claim: Claim) => Promise<unknown>
  /** Ends the claim, once the work is stopped. */
  forget: (claim: Claim) => Promise<unknown>
  hash: string
  holds?: Holds
  /** Right before the file is asked for, such as to check its folder. */
  before?: () => Promise<unknown>
  create: (id: string) => Promise<DriveFile>
}

/**
 * Create a private file once, however often it is tried. What an earlier try created counts if it holds what was sent
 * and nobody else can see it, wherever it is by now. It can hold an earlier version of what is wanted, which the
 * caller sees by its checksum.
 */
export async function createOnce({ drive, claim, keep, forget, hash, holds, before, create }: Creation, signal: AbortSignal): Promise<DriveFile> {
  async function onlyMine(file: DriveFile, claimed: Claim, changed = false) {
    if (!changed && file.shared === false) return file
    throw new EarlierFileFound(file, () => forget(claimed), changed)
  }
  const earlier = await outcomeOf(drive, claim, signal, holds)
  if (earlier.file) return onlyMine(earlier.file, claim!, earlier.state === 'changed')
  // The user put it in the trash, so a retry asks for a new one.
  if (earlier.state === 'trashed') claim = undefined
  await before?.()
  const next: Claim = { id: claim?.id ?? await drive.reserve(signal), hashes: [...new Set([...claim?.hashes ?? [], hash])] }
  signal.throwIfAborted()
  await keep(next)
  signal.throwIfAborted()
  try {
    return await onlyMine(await createClaimed(drive, next, hash, signal, () => create(next.id)), next)
  } catch (cause) {
    if (cause instanceof AlreadyCreated) cause.forget = () => forget(next)
    throw cause
  }
}
