<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useDriveView } from '../composables/driveView'
import type { Breakdown } from '../lib/types'
import { formatTime } from '../lib/time'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowUpRightFromSquare, faBackward, faFilm, faFolderOpen, faForward, faKey, faPlay, faRepeat, faRightLeft, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import { getLocalVideo, releaseLocalVideo, setLocalVideo } from '../composables/localVideos'

const props = defineProps<{
  breakdown: Breakdown
  /** Hide controls that change the breakdown (Remove Video), for the view mode. */
  readOnly?: boolean
}>()
const emit = defineEmits<{ loopCleared: [] }>()

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5]
const speed = ref(1)
const mirrored = ref(false)
/** This browser can't play the local file. */
const unplayable = ref(false)

const drive = useDriveView()
const local = computed(() => drive ? drive.video.value : (props.breakdown.video?.kind === 'local' ? getLocalVideo(props.breakdown.id) : null))
/** Whether there is a player. Without one its controls can do nothing, so they aren't shown. */
const ready = computed(() => Boolean(local.value) && !unplayable.value)
watch(local, () => { unplayable.value = false })
/** Whether the Video is playing (buffering counts as playing, so it doesn't flicker). */
const playing = ref(false)

const videoEl = ref<HTMLVideoElement>()

function reopen(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (!setLocalVideo(props.breakdown.id, file)) return
  props.breakdown.video = { kind: 'local', fileName: file.name }
}

/* ---------- controls ---------- */
function getCurrentTime(): number | null {
  return videoEl.value?.currentTime ?? null
}
function duration(): number {
  return videoEl.value?.duration ?? Number.NaN
}
function seek(seconds: number, play = true) {
  if (!videoEl.value) return
  videoEl.value.currentTime = Math.max(0, seconds)
  if (play) videoEl.value.play().catch(() => {})
}
function pause() {
  videoEl.value?.pause()
}
function togglePlay() {
  if (videoEl.value?.paused) videoEl.value.play().catch(() => {})
  else pause()
}

/*
 * Space plays/pauses from anywhere on the page, except while typing in a field. The <video>
 * itself is left alone: when it has focus it already toggles on Space.
 */
function onSpace(event: KeyboardEvent) {
  if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey || !ready.value) return
  const target = event.target as HTMLElement
  if (target.closest('input, textarea, select, video, [contenteditable]:not([contenteditable="false"])')) return
  // Also stops a focused button from being clicked and the page from scrolling.
  event.preventDefault()
  if (!event.repeat) togglePlay()
}
window.addEventListener('keydown', onSpace)
function nudge(delta: number) {
  const now = getCurrentTime()
  if (now == null) return
  const d = duration()
  seek(Number.isFinite(d) ? Math.min(d, now + delta) : now + delta, false)
}
watch(speed, rate => {
  if (videoEl.value) videoEl.value.playbackRate = rate
})

/* ---------- A–B loop (or a single play-through of a segment) ---------- */
const loop = ref<{ start: number; end: number | null; label: string; once: boolean } | null>(null)
let loopTimer: ReturnType<typeof setInterval> | undefined
let lastTickAt = 0
let lastTickTime = 0
/** Play start→end over and over, or with `once` play it a single time and pause. */
function setLoop(start: number, end: number | null, label: string, once = false) {
  loop.value = { start, end, label, once }
  lastTickAt = performance.now()
  lastTickTime = start
  seek(start)
  clearInterval(loopTimer)
  loopTimer = setInterval(() => {
    if (!loop.value) return
    const now = getCurrentTime()
    if (now == null) return
    const d = duration()
    // The overlap can push the end past the Video's last frame: wrap just before it.
    const last = Number.isFinite(d) ? d - 0.3 : Number.POSITIVE_INFINITY
    const end = Math.min(loop.value.end ?? last, last)
    const at = performance.now()
    // A jump bigger than playback explains, landing outside the loop, is the viewer moving
    // the playhead elsewhere (player's seek bar, another Segment): let them go.
    const played = ((at - lastTickAt) / 1000) * speed.value
    const jumped = Math.abs(now - lastTickTime) > played + 1
    lastTickAt = at
    lastTickTime = now
    if (jumped && (now < loop.value.start - 0.5 || now > end + 0.5)) clearLoop()
    else if (now >= end && loop.value.once) {
      pause()
      clearLoop()
    } else if (now >= end) seek(loop.value.start)
  }, 50)
}
function clearLoop() {
  loop.value = null
  clearInterval(loopTimer)
  emit('loopCleared')
}

function removeVideo() {
  clearLoop()
  releaseLocalVideo(props.breakdown.id)
  props.breakdown.video = null
}

watch(
  () => props.breakdown.video,
  () => {
    if (!props.breakdown.video) clearLoop()
  },
)
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onSpace)
  clearInterval(loopTimer)
})

defineExpose({ getCurrentTime, seek, pause, togglePlay, nudge, setLoop, clearLoop, ready, playing, loop })
</script>

<template>
  <aside class="video-panel panel" aria-label="Video player">
    <div class="stage" :class="{ mirrored }">
      <video
        v-if="local && ready"
        ref="videoEl"
        :src="local.url"
        controls
        playsinline
        preload="metadata"
        @loadedmetadata="videoEl && (videoEl.playbackRate = speed)"
        @error="unplayable = !drive"
        @play="playing = true"
        @pause="playing = false"
        @ended="playing = false"
        @emptied="playing = false"
      />
      <div v-else-if="breakdown.video?.kind === 'local'" class="unavailable">
        <p v-if="unplayable">This browser can’t play <strong>{{ breakdown.video.fileName }}</strong>. Open a file in another video format, such as MP4.</p>
        <p v-else>
          This Breakdown uses <strong>{{ breakdown.video.fileName }}</strong>. Local Videos stay on your device, so it needs to
          be re-opened after a reload.
        </p>
        <label class="btn primary">
          Re-open Video
          <input class="visually-hidden" type="file" accept="video/*,.mov,.mp4,.webm,.m4v" @change="reopen" />
        </label>
      </div>
      <!-- A Drive recording that is loading or unavailable. -->
      <div v-else class="unavailable">
        <FontAwesomeIcon :icon="faFilm" class="film" />
        <template v-if="drive?.media.status">
          <p role="status">{{ drive.media.status }}</p>
          <div class="ways">
            <template v-if="drive.media.failed === 'access'">
              <a class="btn primary" :href="drive.media.address" target="_blank" rel="noopener">Request access <FontAwesomeIcon :icon="faArrowUpRightFromSquare" /></a>
              <button type="button" @click="drive.media.authorize()"><FontAwesomeIcon :icon="faKey" /> Authorize Video</button>
              <button type="button" @click="drive.media.authorize(true)"><FontAwesomeIcon :icon="faFolderOpen" /> Browse Drive</button>
            </template>
            <a v-else class="btn" :href="drive.media.address" target="_blank" rel="noopener">Open Video in Drive</a>
            <button v-if="drive.media.failed && drive.media.failed !== 'size'" type="button" @click="drive.media.retry()"><FontAwesomeIcon :icon="faRotateRight" /> Retry Video</button>
            <button v-if="drive.media.failed === 'playback'" type="button" @click="drive.media.retry(false)">Retry without caching</button>
          </div>
        </template>
      </div>
    </div>
    <div v-if="ready || !readOnly || $slots.tools" class="tools">
      <template v-if="ready">
        <button type="button" class="small" aria-label="Back 5 seconds" @click="nudge(-5)"><FontAwesomeIcon :icon="faBackward" /> 5s</button>
        <button type="button" class="small" aria-label="Forward 5 seconds" @click="nudge(5)">5s <FontAwesomeIcon :icon="faForward" /></button>
        <button type="button" class="small" @click="seek(0)">Restart</button>
        <label class="speed">
          Speed
          <select v-model.number="speed" aria-label="Playback speed">
            <option v-for="s in SPEEDS" :key="s" :value="s">{{ s }}×</option>
          </select>
        </label>
        <button type="button" class="small" :aria-pressed="mirrored" title="Flip horizontally, like a studio mirror" @click="mirrored = !mirrored">
          <FontAwesomeIcon :icon="faRightLeft" /> Mirror
        </button>
      </template>
      <button v-if="!readOnly" type="button" class="small" @click="removeVideo">Remove Video</button>
      <slot name="tools" />
    </div>
    <slot />
    <div v-if="loop" class="loop">
      <span>
        <FontAwesomeIcon :icon="loop.once ? faPlay : faRepeat" /> {{ loop.once ? 'Playing' : 'Looping' }}
        <strong>{{ loop.label }}</strong> ·
        {{ formatTime(loop.start) }}–{{ loop.end != null ? formatTime(loop.end) : 'end' }}
      </span>
      <button type="button" class="small" @click="clearLoop">{{ loop.once ? 'Keep playing' : 'Stop loop' }}</button>
    </div>
    <div v-if="local && ready" class="caption">{{ local.name }} · {{ drive ? 'Playing from Drive' : 'local playback' }}</div>
  </aside>
</template>

<style scoped>
.video-panel { overflow: hidden; min-width: 0; }
.stage { background: #151a18; }
.stage.mirrored video { transform: scaleX(-1); }
video { width: 100%; display: block; max-height: 65vh; }
.unavailable { display: grid; align-content: center; justify-items: center; gap: 12px; min-height: 120px; color: #e6ece8; padding: 28px 22px; text-align: center; }
.unavailable p { margin: 0; font-size: 14px; overflow-wrap: anywhere; }
.film { color: #8b9a92; font-size: 26px; }
.ways { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.tools { padding: 12px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.speed { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--muted); }
[aria-pressed='true'] { background: var(--accent-soft); border-color: var(--focus); }
.loop {
  margin: 0 12px 10px;
  padding: 7px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  background: var(--accent-soft);
  border-radius: 8px;
  font-size: 13px;
}
.caption { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; padding: 0 12px 12px; }
@media (max-width: 850px) { video { max-height: 50vh; } }
</style>
