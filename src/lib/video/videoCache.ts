import type { DriveFile } from '../drive/drive'
import { DriveError } from '../drive/driveErrors'

export class BrowserStorageFull extends DriveError {}

const directory = 'drive-videos'
const budget = 512 * 1024 * 1024

async function folder() {
  const root = await navigator.storage.getDirectory()
  return root.getDirectoryHandle(directory, { create: true })
}

// Never invalidate another tab's file-backed object URL. Oldest writes
// go first. Active files can temporarily keep the cache above budget.
async function trim(dir: FileSystemDirectoryHandle, limit: number) {
  const files = []
  let total = 0
  for await (const handle of dir.values()) {
    if (handle.kind !== 'file') continue
    const file = await handle.getFile()
    total += file.size
    files.push(file)
  }
  for (const file of files.sort((a, b) => a.lastModified - b.lastModified)) {
    if (limit && total <= limit) break
    await navigator.locks.request('video:' + file.name, { ifAvailable: true }, async lock => {
      if (!lock) return
      await dir.removeEntry(file.name)
      total -= file.size
    })
  }
  return total <= limit
}

export async function clearVideoCache() {
  try { return await trim(await folder(), 0) }
  catch { return false }
}

/**
 * Keep cached bytes on disk for a reader that outlives its grant, such as a
 * Local Breakdown. Call it while the download's own lifetime is still active.
 */
export function holdVideo(key: string | undefined) {
  if (!key || !navigator.locks) return Promise.resolve(async () => {})
  return new Promise<() => Promise<void>>((resolve, reject) => {
    let release: () => void
    const released = new Promise<void>(done => { release = done })
    const lock: Promise<void> = navigator.locks.request('video:' + key, { mode: 'shared' }, () => {
      resolve(() => {
        release()
        return lock
      })
      return released
    })
    lock.catch(reject)
  })
}

async function checksum(data: Blob, signal: AbortSignal) {
  signal.throwIfAborted()
  if (typeof Worker === 'undefined') {
    return (await import('./videoChecksum')).videoChecksum(data, signal)
  }
  const worker = new Worker(new URL('./videoChecksum.worker.ts', import.meta.url), { type: 'module' })
  let abort: () => void
  try {
    return await new Promise<string>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      worker.onerror = () => reject(new Error('Video checksum failed'))
      worker.onmessage = event => event.data ? resolve(event.data) : reject(new Error('Unreadable Video'))
      worker.postMessage(data)
    })
  } finally {
    signal.removeEventListener('abort', abort!)
    worker.terminate()
  }
}

type Transfer = () => Promise<ReadableStream<Uint8Array>>
export async function videoBytes(
  key: string | undefined, file: DriveFile, signal: AbortSignal, transfer: Transfer, report: (text: string) => void,
) {
  const size = Number(file.size)
  async function verified(data: Blob) {
    signal.throwIfAborted()
    if (!data.size || (size && size !== data.size)) return false
    if (!file.sha256Checksum) return true
    report('Checking Video…')
    return await checksum(data, signal) === file.sha256Checksum
  }
  function typed(data: Blob) {
    return data.slice(0, data.size, file.mimeType)
  }
  async function temporary() {
    signal.throwIfAborted()
    const data = await new Response(await transfer()).blob()
    if (!await verified(data)) throw damaged()
    return typed(data)
  }

  if (!key || !navigator.locks || !navigator.storage?.getDirectory || size > budget) return temporary()
  const dir = await folder().catch(() => undefined)
  if (!dir) return temporary()

  async function readOrFill(dir: FileSystemDirectoryHandle, name: string) {
    let handle
    try {
      handle = await dir.getFileHandle(name, { create: true })
      const data = await handle.getFile()
      if (await verified(data)) return typed(data)
    } catch {
      signal.throwIfAborted()
      if (!handle) return temporary()
    }

    const estimate = await navigator.storage.estimate?.().catch(() => undefined)
    const free = (estimate?.quota ?? Infinity) - (estimate?.usage ?? 0)
    // An estimate is only a hint. Make extra room under pressure and still
    // handle failure at any point up to close().
    await trim(dir, free < size ? 0 : budget - size).catch(() => {})
    signal.throwIfAborted()
    let sink
    try {
      sink = await handle.createWritable()
    } catch {
      await dir.removeEntry(name).catch(() => {})
      return temporary()
    }
    try {
      const stream = await transfer()
      await stream.pipeTo(sink, { signal })
      const data = await handle.getFile()
      if (!await verified(data)) throw damaged()
      return typed(data)
    } catch (error) {
      await sink.abort().catch(() => {})
      await dir.removeEntry(name).catch(() => {})
      if (error instanceof DOMException && error.name === 'QuotaExceededError') {
        throw new BrowserStorageFull('Browser storage full. Retry without caching or open the Video in Drive.')
      }
      throw error
    }
  }

  // Hold a shared lock until the last consumer releases playback. Only one
  // tab can fill this revision at a time, including after an interrupted write.
  return new Promise<Blob>((resolve, reject) => {
    navigator.locks.request('video:' + key, { mode: 'shared', signal }, async () => {
      const data = await navigator.locks.request('fill:' + key, { signal }, () => readOrFill(dir, key))
      signal.throwIfAborted()
      resolve(data)
      await new Promise<void>(done => signal.addEventListener('abort', () => done(), { once: true }))
    }).catch(reject)
  })
}

function damaged() {
  return new DriveError('Video incomplete or changed. Retry Video to get the latest recording.')
}
