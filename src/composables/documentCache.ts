import { isDocument } from '../lib/driveLibrary'
import { shallowReactive } from 'vue'
import type { ConnectedWorkspace, DriveFile } from '../lib/drive'
import { openDocument } from '../lib/driveDocuments'
import type { Breakdown, DriveReference } from '../lib/types'

const refreshInterval = 5 * 60_000
type Snapshot = Awaited<ReturnType<typeof openDocument>>

/** One cache per grant. Only confirmed, read-only snapshots belong here. */
export function createDocumentCache(workspace: ConnectedWorkspace) {
  const { drive, signal } = workspace
  const entries = shallowReactive(new Map<string, Snapshot | null>())
  const pending = new Map<string, Promise<Snapshot>>()

  function preview(id: string) {
    const entry = entries.get(id)
    return entry && entry.plan
  }

  function remember(file: DriveFile, plan: Breakdown) {
    if (signal.aborted) return
    // An older background read must never replace a confirmed save.
    pending.delete(file.id)
    entries.set(file.id, { file, plan })
  }

  function read(ref: DriveReference, fresh = false) {
    signal.throwIfAborted()
    const current = pending.get(ref.id)
    if (current && !fresh) return current
    const cached = entries.get(ref.id)
    const request = openDocument(drive, ref, signal, cached ?? undefined)
      .then(result => {
        signal.throwIfAborted()
        if (pending.get(ref.id) === request) entries.set(ref.id, result)
        return result
      })
      .catch(error => {
        if (pending.get(ref.id) === request) entries.set(ref.id, null)
        throw error
      })
      .finally(() => {
        if (pending.get(ref.id) === request) pending.delete(ref.id)
      })
    pending.set(ref.id, request)
    return request
  }

  let visible = workspace.files
  let warming: DriveFile[] | undefined
  async function warm() {
    if (warming === visible || signal.aborted) return
    warming = visible
    const current = visible
    const queue = current.filter(isDocument).values()
    async function worker() {
      for (const file of queue) {
        if (signal.aborted || current !== visible) return
        // A failure is local to the card. Opening it can retry and explain the error.
        await read(file).catch(() => {})
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
    if (warming === current) warming = undefined
  }

  const timer = setInterval(warm, refreshInterval)
  signal.addEventListener('abort', () => {
    clearInterval(timer)
    pending.clear()
    entries.clear()
  }, { once: true })
  void warm()
  function show(files: DriveFile[]) {
    if (visible === files) return
    visible = files
    void warm()
  }
  /** A changed copy of the listing being swept, such as after a save. The next sweep covers it. */
  function follow(previous: DriveFile[], next: DriveFile[]) {
    if (visible === previous) visible = next
  }
  function forget(id: string) {
    pending.delete(id)
    entries.delete(id)
  }
  return { preview, read, remember, show, follow, forget }
}
