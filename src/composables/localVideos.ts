import { reactive } from 'vue'
import { checkVideoSize, VideoTooLarge } from '../lib/videoSize'
import { tell } from './messages'

/**
 * Object URLs for local video files, keyed by Breakdown id. They only live for the
 * browser session; Breakdowns remember the file name so we can ask to re-open it.
 * A recording saved from Drive can play from cached bytes: `release` frees those.
 */
const urls = reactive(new Map<string, { url: string; name: string; file: File; release?: () => Promise<void> }>())

export function getLocalVideo(breakdownId: string) {
  return urls.get(breakdownId) ?? null
}

export function setLocalVideo(breakdownId: string, file: File, release?: () => Promise<void>) {
  try {
    checkVideoSize(file.size)
  } catch (error) {
    if (!(error instanceof VideoTooLarge)) throw error
    tell('“' + file.name + '” wasn’t added. ' + error.message, { tone: 'error' })
    return false
  }
  releaseLocalVideo(breakdownId)
  urls.set(breakdownId, { url: URL.createObjectURL(file), name: file.name, file, release })
  return true
}

export function releaseLocalVideo(breakdownId: string) {
  const current = urls.get(breakdownId)
  if (current) URL.revokeObjectURL(current.url)
  urls.delete(breakdownId)
  return current?.release?.()
}

/** Keep playing the same file for a Breakdown that got a new ID. */
export function moveLocalVideo(from: string, to: string) {
  const current = urls.get(from)
  if (!current) return
  urls.set(to, current)
  urls.delete(from)
}

/** Resolves once cached bytes are free to be cleared. */
export function releaseLocalVideos() {
  return Promise.all([...urls.keys()].map(releaseLocalVideo))
}

window.addEventListener('pagehide', () => urls.forEach(v => URL.revokeObjectURL(v.url)))
