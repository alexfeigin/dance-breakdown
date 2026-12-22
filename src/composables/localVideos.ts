import { reactive } from 'vue'
import { checkVideoSize, VideoTooLarge } from '../lib/videoSize'
import { flash } from './flash'

/**
 * Object URLs for local video files, keyed by breakdown id. They only live for the
 * browser session; breakdowns remember the file name so we can ask to re-open it.
 */
const urls = reactive(new Map<string, { url: string; name: string; file: File }>())

export function getLocalVideo(breakdownId: string) {
  return urls.get(breakdownId) ?? null
}

export function setLocalVideo(breakdownId: string, file: File) {
  try {
    checkVideoSize(file.size)
  } catch (error) {
    if (!(error instanceof VideoTooLarge)) throw error
    flash(error.message, 5000)
    return false
  }
  releaseLocalVideo(breakdownId)
  urls.set(breakdownId, { url: URL.createObjectURL(file), name: file.name, file })
  return true
}

export function releaseLocalVideo(breakdownId: string) {
  const current = urls.get(breakdownId)
  if (current) URL.revokeObjectURL(current.url)
  urls.delete(breakdownId)
}

window.addEventListener('pagehide', () => urls.forEach(v => URL.revokeObjectURL(v.url)))
