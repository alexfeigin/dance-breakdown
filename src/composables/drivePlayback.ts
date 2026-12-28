import { ref, shallowRef, type Ref } from 'vue'
import type { DriveReference } from '../lib/breakdown/types'
import { AccessLost } from '../lib/drive/driveErrors'
import { checkVideo, downloadVideo, type PlayingVideo, recordingChanged } from '../lib/drive/driveVideo'
import { newestOnly, untilAny } from '../lib/signals'
import { explain } from '../lib/userFacingError'
import { VideoTooLarge } from '../lib/video/videoSize'
import type { Workspace } from './driveWorkspace'

/** The Video of the Drive Breakdown on a page: gets it ready to play, says how that goes, and notices when it was replaced. */
export function useDrivePlayback(page: {
  workspace: Readonly<Ref<Workspace | undefined>>
  /** The Video the Breakdown uses now, with the key every request for it needs. */
  linked: Readonly<Ref<DriveReference | undefined | null>>
  /** Whether this page may play it now. */
  allowed(): boolean
  lifetime: AbortSignal
}) {
  const video = shallowRef<{ url: string; name: string; identity: PlayingVideo }>()
  const status = ref('')
  const failed = ref<'access' | 'playback' | 'size'>()
  // Save locally joins the transfer that playback uses, so it follows the same caching choice.
  const persisted = ref(true)
  const playbacks = newestOnly()
  const checks = newestOnly()
  /** Ends when this Video is released, not with the connection that loaded it. */
  let playing: AbortSignal | undefined

  function release() {
    playbacks.end()
    failed.value = undefined
    status.value = ''
    if (video.value) URL.revokeObjectURL(video.value.url)
    video.value = undefined
  }
  function fail(cause: unknown) {
    release()
    if (cause instanceof VideoTooLarge) {
      status.value = cause.playbackMessage
      failed.value = 'size'
      return
    }
    status.value = explain(cause) ?? 'Video unavailable. Check your connection.'
    failed.value = cause instanceof AccessLost ? 'access' : 'playback'
  }
  async function load(persist = true) {
    const target = page.workspace.value
    const ref = page.linked.value
    if (!target || !ref || !page.allowed()) return
    release()
    playing = playbacks.begin()
    persisted.value = persist
    const signal = untilAny(target.signal, page.lifetime, playing)
    status.value = 'Preparing Video…'
    try {
      const result = await downloadVideo(target, ref, signal, text => {
        if (!signal.aborted) status.value = text
      }, persist)
      signal.throwIfAborted()
      video.value = { url: URL.createObjectURL(result.data), name: result.name, identity: result.identity }
      status.value = ''
    } catch (cause) {
      if (!signal.aborted) fail(cause)
    }
  }
  /** Ask Drive whether it is still the same recording, and load the new one. */
  async function check() {
    checks.end()
    const target = page.workspace.value
    const ref = page.linked.value
    if (!target || !video.value || !playing || !ref) return
    const signal = checks.begin(target.signal, playing)
    try {
      const file = await checkVideo(target, ref, signal)
      if (!signal.aborted && recordingChanged(video.value.identity, file)) void load()
    } catch (cause) {
      if (!signal.aborted) fail(cause)
    }
  }
  return {
    video, status, failed, persisted, load, release, check, cancelCheck: checks.end,
    /** The player couldn't play this source. */
    unplayable(url: string) {
      if (url !== video.value?.url) return
      release()
      status.value = 'Playback failed. Retry Video or try another format in Drive.'
      failed.value = 'playback'
    },
  }
}
