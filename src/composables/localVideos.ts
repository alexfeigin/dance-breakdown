import { reactive } from 'vue'

/**
 * Object URLs for local video files, keyed by plan id. They only live for the
 * browser session; plans remember the file name so we can ask to re-open it.
 */
const urls = reactive(new Map<string, { url: string; name: string }>())

export function getLocalVideo(planId: string) {
  return urls.get(planId) ?? null
}

export function setLocalVideo(planId: string, file: File) {
  releaseLocalVideo(planId)
  urls.set(planId, { url: URL.createObjectURL(file), name: file.name })
}

export function releaseLocalVideo(planId: string) {
  const current = urls.get(planId)
  if (current) URL.revokeObjectURL(current.url)
  urls.delete(planId)
}

window.addEventListener('pagehide', () => urls.forEach(v => URL.revokeObjectURL(v.url)))
