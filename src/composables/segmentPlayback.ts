import { ref, type ShallowRef } from 'vue'
import type VideoPanel from '../components/VideoPanel.vue'
import type { ReadonlySegment } from '../lib/breakdown/types'
import { segmentTitle } from '../lib/wording'

/** Seconds a Segment's playback runs past the start of the next Segment. */
const LOOP_OVERLAP = 1.25

/** Plays the stretch of the Video that belongs to a Segment, once or on repeat. */
export function useSegmentPlayback(segments: () => readonly ReadonlySegment[], player: Readonly<ShallowRef<InstanceType<typeof VideoPanel> | null>>) {
  /** The Segment that is on repeat. */
  const loopingId = ref<string | null>(null)

  function start(segment: ReadonlySegment, repeat: boolean) {
    if (segment.timestamp == null) return
    const start = segment.timestamp
    const later = segments().map(p => p.timestamp).filter((t): t is number => t != null && t > start)
    // Run a little past the next Segment's start so the transition into it is visible.
    const end = later.length ? Math.min(...later) + LOOP_OVERLAP : null
    const index = segments().indexOf(segment)
    player.value?.setLoop(start, end, `${index + 1}. ${segmentTitle(segment.title)}`, !repeat)
    loopingId.value = repeat ? segment.id : null
  }
  /** On the Segment that is on repeat, start it again and keep repeating. */
  function play(segment: ReadonlySegment) {
    if (loopingId.value === segment.id && segment.timestamp != null) player.value?.seek(segment.timestamp)
    else start(segment, false)
  }
  /** Repeat this Segment, or stop if it is the one on repeat. */
  function toggleLoop(segment: ReadonlySegment) {
    if (loopingId.value === segment.id) player.value?.clearLoop()
    else start(segment, true)
  }
  return {
    loopingId, play, toggleLoop,
    /** The player stopped repeating. */
    loopEnded() { loopingId.value = null },
  }
}
