import { videoChecksum } from './videoChecksum'

// Structured cloning a Blob avoids a recording-sized ArrayBuffer on the UI thread.
self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  self.postMessage(await videoChecksum(data).catch(() => null))
}
