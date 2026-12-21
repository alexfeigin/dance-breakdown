import { readDocument } from './driveDocuments'
import { drivePrefix } from './storageKeys'
import { exportBreakdown } from './transfer'
import type { Breakdown } from './types'

// Synchronous so closing the tab during the debounce needs no final async write.
// Only replace or retire the exact entry this editor last read or wrote.
export function driveDraft(account: string, id: string) {
  const key = drivePrefix + 'draft:' + JSON.stringify([account, id])
  let previous = localStorage.getItem(key)
  const plan = previous === null ? undefined : readDocument(previous)

  const { baseHash, sentHash } = previous === null ? {} : JSON.parse(previous)

  function current() {
    return localStorage.getItem(key) === previous
  }

  function replace(next?: Breakdown, baseHash?: string, sentHash?: string) {
    if (!current()) return false
    if (next) {
      const text = JSON.stringify({ ...exportBreakdown(next), baseHash, sentHash })
      localStorage.setItem(key, text)
      previous = text
    } else if (previous !== null) {
      localStorage.removeItem(key)
      previous = null
    }
    return true
  }
  return {
    plan, current, replace,
    baseHash: typeof baseHash === 'string' ? baseHash : undefined,
    sentHash: typeof sentHash === 'string' ? sentHash : undefined,
  }
}
