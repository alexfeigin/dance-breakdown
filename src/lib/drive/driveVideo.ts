import { checkVideoSize } from '../video/videoSize'
import type { ConnectedWorkspace, DriveFile } from './drive'
import { AccessLost } from './driveErrors'
import type { DriveReference } from '../breakdown/types'
import { holdVideo, videoBytes } from '../video/videoCache'
import { untilAny } from '../signals'

type Target = Pick<ConnectedWorkspace, 'drive' | 'signal' | 'account'>
type Report = (message: string) => void
type Job = { controller: AbortController; consumers: Set<Report>; data: Promise<Blob> }
const active = new WeakMap<Target['drive'], Map<string, Job>>()

async function cacheKey(account: string, file: DriveFile) {
  if (!account || !/^[a-f0-9]{64}$/.test(file.sha256Checksum ?? '') || !(Number(file.size) > 0)) return
  const identity = JSON.stringify([account, file.id, file.sha256Checksum, file.size])
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function checkVideo(target: Target, ref: DriveReference, signal: AbortSignal) {
  signal.throwIfAborted()
  const file = { ...await target.drive.metadata(ref, signal) }
  if (file.id !== ref.id || file.trashed || !file.capabilities?.canDownload) {
    throw new AccessLost('Video download denied. Ask the owner for access.')
  }
  checkVideoSize(Number(file.size))
  return file
}

export interface PlayingVideo {
  size: number
  checksum?: string
  revision?: string
}

// A foreground check concerns the bytes already playing. Missing metadata
// alone is not evidence of a replacement. A new open still requires a hash
// to reuse bytes from storage or another consumer.
export function recordingChanged(playing: PlayingVideo, file: DriveFile) {
  if (file.size && Number(file.size) !== playing.size) return true
  if (playing.checksum && file.sha256Checksum) return playing.checksum !== file.sha256Checksum
  return !!playing.revision && !!file.headRevisionId && playing.revision !== file.headRevisionId
}

// Playback and Save locally each supply a lifetime that ends when they release
// the Blob. `hold` keeps it readable beyond that. Even an active transfer is
// joined only after a live check. Cached and uncached transfers stay separate:
// one must reach the disk and the other must avoid it.
export async function downloadVideo(
  target: Target, ref: DriveReference, lifetime: AbortSignal, report: Report, persist = true,
) {
  const signal = untilAny(target.signal, lifetime)
  const file = await checkVideo(target, ref, signal)
  const { drive } = target
  const key = await cacheKey(target.account.permissionId, file)
  const jobKey = key && (persist ? '' : 'uncached:') + key
  signal.throwIfAborted()
  const jobs = active.get(drive) ?? new Map<string, Job>()
  active.set(drive, jobs)
  let job = jobKey && jobs.get(jobKey)
  if (!job) {
    const controller = new AbortController()
    const consumers = new Set<Report>()
    const notify = (text: string) => consumers.forEach(fn => fn(text))
    const transfer = async () => {
      controller.signal.throwIfAborted()
      const stream = await drive.media({ ...file, resourceKey: file.resourceKey ?? ref.resourceKey }, controller.signal)
      let bytes = 0
      const size = Number(file.size)
      return stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, output) {
          bytes += chunk.length
          // Metadata can be missing or stale by the time the response arrives.
          checkVideoSize(bytes)
          notify('Downloading Video · ' + (size ? Math.floor(100 * bytes / size) + '%' : bytes + ' bytes'))
          output.enqueue(chunk)
        },
      }), { signal: controller.signal })
    }
    const data = videoBytes(persist ? key : undefined, file, controller.signal, transfer, notify)
    job = { controller, consumers, data }
    if (jobKey) jobs.set(jobKey, job)
  }
  const current = job
  const listener = (text: string) => report(text)
  current.consumers.add(listener)
  function release() {
    signal.removeEventListener('abort', release)
    if (!current.consumers.delete(listener)) return
    if (!current.consumers.size) {
      current.controller.abort()
      if (jobKey) jobs.delete(jobKey)
    }
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    const data = await new Promise<Blob>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      current.data.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
    signal.throwIfAborted()
    const identity: PlayingVideo = { size: data.size, checksum: file.sha256Checksum, revision: file.headRevisionId }
    return { name: file.name, identity, data, hold: () => holdVideo(persist ? key : undefined) }
  } catch (error) {
    release()
    throw error
  }
}
