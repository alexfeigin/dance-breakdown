import type { Breakdown } from '../breakdown/types'
import type { DriveDocument } from './driveDocuments'

/** Edits that Drive doesn't have, and what is known about the versions they come from. */
export interface Edits {
  breakdown: Breakdown
  /** Checksum of the version in Drive that they are based on. */
  base?: string
  /** Checksums of what was sent to Drive without an answer. Any of it can have arrived, or still arrive. */
  sent: readonly string[]
}

/**
 * What the version in Drive means for edits that it doesn't have. This is the only place that decides it: when a
 * Breakdown is opened, looked at again, saved or recovered.
 *
 * - `same`: Drive has exactly these edits. Nothing is left to save.
 * - `arrived`: Drive has what this browser sent, or what the edits are based on in another format. The edits go on from that.
 * - `based`: Drive has the version they are based on, also again after it had another. They can be saved.
 * - `competes`: Drive has something that the user hasn't seen, or nobody knows what the edits are based on. The user chooses.
 * - `unknown`: there is no checksum for it, such as while Drive has no file yet. That alone changes nothing.
 */
export type Standing = 'same' | 'arrived' | 'based' | 'competes' | 'unknown'

export function standing({ breakdown, base, sent }: Edits, inDrive: Pick<DriveDocument, 'file' | 'breakdown' | 'sameAs'>): Standing {
  const { sha256Checksum: hash } = inDrive.file
  if (JSON.stringify(breakdown) === JSON.stringify(inDrive.breakdown)) return 'same'
  if (!hash) return 'unknown'
  if (sent.includes(hash)) return 'arrived'
  if (base === hash) return 'based'
  return continues({ base, sent }, inDrive.sameAs) ? 'arrived' : 'competes'
}

/** Whether edits come from the content that these checksums stand for, in whichever format. */
export const continues = ({ base, sent }: Pick<Edits, 'base' | 'sent'>, sameAs: readonly string[]) =>
  sameAs.some(hash => hash === base || sent.includes(hash))
