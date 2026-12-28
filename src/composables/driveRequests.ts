import { ref } from 'vue'
import type { DriveFile } from '../lib/drive/drive'
import { itemName } from '../lib/drive/driveLibrary'
import { trackWrites } from '../lib/drive/editLease'
import { explain } from '../lib/userFacingError'
import { about } from '../lib/wording'
import type { Workspace } from './driveWorkspace'
import { tell } from './messages'

/**
 * What to say if the reason is unknown, and what it is about. `sent`: whether a change went to Drive. That is
 * news even if the page was left meanwhile. A read that nobody waits for any more isn't.
 */
interface Failure { otherwise?: string; about?: string; sent?: () => boolean }

/** What the user asks of Drive in a library, one at a time. It never rejects, but tells what went wrong. */
export function useDriveRequests(target: Workspace, signal: AbortSignal) {
  const busy = ref(false)
  let running: Promise<void> | undefined

  /** Does nothing while something else is running, which the controls show by being disabled. */
  function run(action: () => Promise<void>, failure?: Failure): Promise<void> {
    if (busy.value) return Promise.resolve()
    return running = perform(action, failure)
  }
  async function idle() {
    while (busy.value) await running
  }
  /** For what the user did while Drive was still answering, such as a drop. */
  async function runNext(action: () => Promise<void>, failure?: Failure) {
    await idle()
    return run(action, failure)
  }
  /** Change an item in Drive through the workspace that `action` gets. */
  function change(item: DriveFile, action: (through: Workspace) => Promise<void>, start = run) {
    const { workspace, sent } = trackWrites(target)
    const name = itemName(item)
    return start(() => action(workspace), { otherwise: 'The change to “' + name + '” is not confirmed. Check Drive before retrying.', about: name, sent })
  }
  async function perform(action: () => Promise<void>, { otherwise = 'Drive request failed. Try again.', about: name, sent }: Failure = {}) {
    busy.value = true
    try {
      await action()
    } catch (cause) {
      if (sent?.() || !signal.aborted) {
        const text = (!signal.aborted && explain(cause)) || otherwise
        tell(name ? about(name, text) : text, { tone: 'error', signal: target.accountSignal })
      }
    } finally {
      busy.value = false
    }
  }
  return { busy, run, runNext, change, idle }
}
