import { readDocument } from './driveDocuments'
import { drivePrefix } from './storageKeys'
import { exportBreakdown } from './transfer'
import type { Breakdown } from './types'

/**
 * A new document this draft is being saved to with **Keep both**. It stays with the
 * draft, so a retry continues the same document, even after a reload.
 */
export interface DraftCopy {
  /** The Drive file ID reserved for it. */
  id: string
  /** Checksums of everything sent to that file. */
  hashes: string[]
  /** New Breakdown and Segment IDs, by the ones in the draft. */
  ids: Record<string, string>
}

function validCopy(copy: Partial<DraftCopy> | undefined): copy is DraftCopy {
  return typeof copy?.id === 'string' && Array.isArray(copy.hashes) && !!copy.ids && typeof copy.ids === 'object'
}

const draftKey = (account: string, id: string) => drivePrefix + 'draft:' + JSON.stringify([account, id])

/** Whether edits are waiting in this browser. Storage that can't be read may hold some. */
export function hasDraft(account: string, id: string) {
  try {
    return localStorage.getItem(draftKey(account, id)) !== null
  } catch {
    return true
  }
}

// Synchronous so closing the tab during the debounce needs no final async write.
// Only replace or retire the exact entry this editor last read or wrote.
export function driveDraft(account: string, id: string) {
  const key = draftKey(account, id)
  let previous = localStorage.getItem(key)
  const plan = previous === null ? undefined : readDocument(previous)

  const { baseHash, sentHash, copy } = previous === null ? {} : JSON.parse(previous)

  function current() {
    return localStorage.getItem(key) === previous
  }

  const entry = {
    plan, current,
    baseHash: typeof baseHash === 'string' ? baseHash : undefined,
    sentHash: typeof sentHash === 'string' ? sentHash : undefined,
    /** Stored with the next `replace`. */
    copy: validCopy(copy) ? copy : undefined as DraftCopy | undefined,
    replace(next?: Breakdown, baseHash?: string, sentHash?: string) {
      if (!current()) return false
      if (next) {
        const text = JSON.stringify({ ...exportBreakdown(next), baseHash, sentHash, copy: entry.copy })
        localStorage.setItem(key, text)
        previous = text
      } else if (previous !== null) {
        localStorage.removeItem(key)
        previous = null
      }
      return true
    },
  }
  return entry
}
