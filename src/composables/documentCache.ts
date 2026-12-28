import { isDocument } from '../lib/drive/driveLibrary'
import { shallowReactive } from 'vue'
import type { ConnectedWorkspace, DriveFile } from '../lib/drive/drive'
import { AccessLost, GrantExpired } from '../lib/drive/driveErrors'
import { DamagedDocument, openDocument } from '../lib/drive/driveDocuments'
import type { Breakdown, DriveReference } from '../lib/breakdown/types'
import type { CachedDocument, driveViewWriter } from '../lib/drive/driveViewCache'

const refreshInterval = 5 * 60_000
const recheckAfter = 60_000
type Snapshot = Awaited<ReturnType<typeof openDocument>>

/** The file can't be shown any more. A rejected token, a limit or a lost connection says nothing about the file. */
function unreadable(cause: unknown) {
  return cause instanceof DamagedDocument || (cause instanceof AccessLost && !(cause instanceof GrantExpired))
}

/**
 * One cache per grant. Only confirmed, read-only snapshots belong here. It
 * starts from the previews remembered for this account and keeps them in step.
 * After the grant ends its previews stay readable, for the tiles left on screen.
 */
export function createDocumentCache(
  workspace: ConnectedWorkspace, remembered: CachedDocument[] = [], store?: ReturnType<typeof driveViewWriter>,
) {
  const { drive, signal } = workspace
  const entries = shallowReactive(new Map<string, Snapshot | null>(remembered.map(entry => [entry.file.id, entry])))
  const pending = new Map<string, Promise<Snapshot>>()
  // When each document was last confirmed, so a listing replaced moments after a sweep is not checked twice.
  const checked = new Map<string, number>()
  function keep(entry: Snapshot) {
    entries.set(entry.file.id, entry)
    void store?.document(entry)
  }

  function preview(id: string) {
    const entry = entries.get(id)
    return entry && entry.breakdown
  }

  /** The checksum of the revision that the preview shows. */
  function revision(id: string) {
    return entries.get(id)?.file.sha256Checksum
  }

  /** The preview is of someone else's document, which they can stop sharing at any time. */
  function borrowed(id: string) {
    const entry = entries.get(id)
    return !!entry && !entry.file.ownedByMe
  }

  function remember(file: DriveFile, breakdown: Breakdown) {
    if (signal.aborted) return
    // An older background read must never replace a confirmed save.
    pending.delete(file.id)
    keep({ file, breakdown })
  }

  function read(ref: DriveReference, fresh = false) {
    signal.throwIfAborted()
    const current = pending.get(ref.id)
    if (current && !fresh) return current
    const cached = entries.get(ref.id)
    const request = openDocument(drive, ref, signal, cached ?? undefined)
      .then(result => {
        signal.throwIfAborted()
        if (pending.get(ref.id) === request) keep(result)
        checked.set(ref.id, Date.now())
        return result
      })
      .catch(error => {
        if (pending.get(ref.id) === request) {
          // The next sweep retries, even if the document was confirmed moments ago.
          checked.delete(ref.id)
          if (unreadable(error)) {
            entries.set(ref.id, null)
            void store?.drop(ref.id)
          } else if (!entries.get(ref.id) && !(error instanceof GrantExpired)) {
            // Nothing to show here. What another tab stored stays.
            entries.set(ref.id, null)
          }
        }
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
        if (Date.now() - (checked.get(file.id) ?? -Infinity) < recheckAfter) continue
        // A failure is local to the card. Opening it can retry and explain the error.
        await read(file).catch(() => {})
      }
    }
    await Promise.all(Array.from({ length: 4 }, worker))
    if (warming === current) warming = undefined
  }

  if (!signal.aborted) {
    const timer = setInterval(warm, refreshInterval)
    signal.addEventListener('abort', () => {
      clearInterval(timer)
      pending.clear()
    }, { once: true })
    void warm()
  }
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
    // If it comes back, such as from Drive trash, it needs a new preview.
    checked.delete(id)
    void store?.drop(id)
  }
  return { preview, revision, borrowed, read, remember, show, follow, forget }
}
