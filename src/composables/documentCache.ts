import { shallowReactive } from 'vue'
import { folderType, type ConnectedWorkspace, type DriveFile } from '../lib/drive'
import { openDocument } from '../lib/driveDocuments'
import type { Breakdown, DriveReference } from '../lib/types'

const refreshInterval = 5 * 60_000
type Snapshot = Awaited<ReturnType<typeof openDocument>>

export function isDocument(file: DriveFile) {
  return file.mimeType !== folderType && (file.name.endsWith('.breakdown') || file.mimeType === 'application/json')
}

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

  function read(ref: DriveReference, refresh = false) {
    signal.throwIfAborted()
    const current = pending.get(ref.id)
    if (current) return current
    const cached = entries.get(ref.id)
    const request = openDocument(drive, ref, signal, refresh ? undefined : cached ?? undefined)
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

  let warming = false
  async function warm() {
    if (warming || signal.aborted) return
    warming = true
    const queue = workspace.files.filter(isDocument).values()
    async function worker() {
      for (const file of queue) {
        if (signal.aborted) return
        // A failure is local to the card. Opening it can retry and explain the error.
        await read(file, true).catch(() => {})
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
    warming = false
  }

  const timer = setInterval(warm, refreshInterval)
  signal.addEventListener('abort', () => {
    clearInterval(timer)
    pending.clear()
    entries.clear()
  }, { once: true })
  void warm()
  return { preview, read, remember }
}
