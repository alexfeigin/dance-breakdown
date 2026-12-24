<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useDriveView } from '../composables/driveView'
import type { Breakdown } from '../lib/types'
import { formatTime } from '../lib/time'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faBackward, faFilm, faForward, faPlay, faRepeat, faRightLeft } from '@fortawesome/free-solid-svg-icons'
import AppMessage from './AppMessage.vue'
import { loadYouTubeApi, type YTPlayer } from '../lib/youtubeApi'
import { getLocalVideo, releaseLocalVideo, setLocalVideo } from '../composables/localVideos'

const props = defineProps<{
  breakdown: Breakdown
  /** Hide controls that change the breakdown (Remove video), for the view mode. */
  readOnly?: boolean
}>()
const emit = defineEmits<{ loopCleared: [] }>()

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5]
const speed = ref(1)
const mirrored = ref(false)
const error = ref('')

const drive = useDriveView()
const local = computed(() => drive ? drive.video.value : (props.breakdown.video?.kind === 'local' ? getLocalVideo(props.breakdown.id) : null))
const youtubeId = computed(() => (props.breakdown.video?.kind === 'youtube' ? props.breakdown.video.videoId : null))
/** Without a player its controls can do nothing, so they aren't shown. */
const playable = computed(() => Boolean(local.value || youtubeId.value))
/** True when a player is actually showing something we can query. */
const ready = computed(() => Boolean(local.value || (youtubeId.value && ytReady.value)))
/** Whether the video is playing (buffering counts as playing, so it doesn't flicker). */
const playing = ref(false)

/* ---------- local <video> ---------- */
const videoEl = ref<HTMLVideoElement>()

function reopen(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  if (!setLocalVideo(props.breakdown.id, file)) return
  props.breakdown.video = { kind: 'local', fileName: file.name }
  error.value = ''
}

/* ---------- YouTube ---------- */
const ytHost = ref<HTMLDivElement>()
const ytReady = ref(false)
let yt: YTPlayer | null = null

async function mountYouTube(videoId: string) {
  error.value = ''
  if (yt) {
    yt.cueVideoById({ videoId })
    return
  }
  try {
    const YT = await loadYouTubeApi()
    await nextTick()
    if (!ytHost.value || youtubeId.value !== videoId) return
    const target = document.createElement('div')
    ytHost.value.replaceChildren(target)
    yt = new YT.Player(target, {
      videoId,
      width: '100%',
      height: '100%',
      playerVars: { playsinline: 1, rel: 0, modestbranding: 1 },
      events: {
        onReady: () => {
          ytReady.value = true
          yt?.setPlaybackRate(speed.value)
        },
        onError: () => (error.value = 'YouTube could not play this video (it may be private or block embedding).'),
        onStateChange: ({ data }) => (playing.value = data === 1 || data === 3),
      },
    })
  } catch (e) {
    error.value = (e as Error).message
  }
}
function destroyYouTube() {
  yt?.destroy()
  yt = null
  ytReady.value = false
  playing.value = false
}
watch(
  youtubeId,
  id => {
    if (id) void mountYouTube(id)
    else destroyYouTube()
  },
  { immediate: true },
)

/* ---------- shared controls ---------- */
function getCurrentTime(): number | null {
  if (local.value && videoEl.value) return videoEl.value.currentTime
  if (yt && ytReady.value) return yt.getCurrentTime()
  return null
}
function duration(): number {
  if (local.value && videoEl.value) return videoEl.value.duration
  if (yt && ytReady.value) return yt.getDuration()
  return Number.NaN
}
function seek(seconds: number, play = true) {
  const t = Math.max(0, seconds)
  if (local.value && videoEl.value) {
    videoEl.value.currentTime = t
    if (play) videoEl.value.play().catch(() => {})
  } else if (yt && ytReady.value) {
    yt.seekTo(t, true)
    if (play) yt.playVideo()
  }
}
function pause() {
  if (local.value && videoEl.value) videoEl.value.pause()
  else if (yt && ytReady.value) yt.pauseVideo()
}
function togglePlay() {
  if (local.value && videoEl.value) {
    if (videoEl.value.paused) videoEl.value.play().catch(() => {})
    else videoEl.value.pause()
  } else if (yt && ytReady.value) {
    if (playing.value) yt.pauseVideo()
    else yt.playVideo()
  }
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
  yt?.setPlaybackRate(rate)
})

/* ---------- A–B loop (or a single play-through of a segment) ---------- */
const loop = ref<{ start: number; end: number | null; label: string; once: boolean } | null>(null)
let loopTimer: ReturnType<typeof setInterval> | undefined
/** When the loop last seeked by itself; the player may report the old position for a moment after. */
let loopSeekAt = 0
let lastTickAt = 0
let lastTickTime: number | null = null
function loopSeek(t: number) {
  loopSeekAt = performance.now()
  seek(t)
}
/** Play start→end over and over, or with `once` play it a single time and pause. */
function setLoop(start: number, end: number | null, label: string, once = false) {
  loop.value = { start, end, label, once }
  lastTickTime = null
  loopSeek(start)
  clearInterval(loopTimer)
  loopTimer = setInterval(() => {
    if (!loop.value) return
    const now = getCurrentTime()
    if (now == null) return
    const d = duration()
    // The overlap can push the end past the video's last frame: wrap just before it.
    const last = Number.isFinite(d) ? d - 0.3 : Number.POSITIVE_INFINITY
    const end = Math.min(loop.value.end ?? last, last)
    const at = performance.now()
    // A jump bigger than playback explains, landing outside the loop, is the viewer moving
    // the playhead elsewhere (player's seek bar, another pattern): let them go.
    const played = ((at - lastTickAt) / 1000) * speed.value
    const jumped = lastTickTime != null && Math.abs(now - lastTickTime) > played + 1
    lastTickAt = at
    lastTickTime = now
    const settled = at - loopSeekAt > 1000
    if (settled && jumped && (now < loop.value.start - 0.5 || now > end + 0.5)) clearLoop()
    else if (now >= end && loop.value.once) {
      pause()
      clearLoop()
    } else if (now >= end) loopSeek(loop.value.start)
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
  destroyYouTube()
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
  destroyYouTube()
})

defineExpose({ getCurrentTime, seek, pause, togglePlay, nudge, setLoop, clearLoop, ready, playing, loop })
</script>

<template>
  <aside class="video-panel panel" aria-label="Video player">
    <div class="stage" :class="{ mirrored }">
      <video
        v-if="local"
        ref="videoEl"
        :src="local.url"
        controls
        playsinline
        preload="metadata"
        @loadedmetadata="videoEl && (videoEl.playbackRate = speed)"
        @error="!drive && (error = 'This video could not be played in this browser. Try another video format.')"
        @play="playing = true"
        @pause="playing = false"
        @ended="playing = false"
        @emptied="playing = false"
      />
      <div v-else-if="youtubeId" class="yt-wrap"><div ref="ytHost" class="yt-host" /></div>
      <div v-else-if="breakdown.video?.kind === 'local'" class="reopen">
        <p>
          This Breakdown uses <strong>{{ breakdown.video.fileName }}</strong>. Local videos stay on your device, so it needs to
          be re-opened after a reload.
        </p>
        <label class="btn primary">
          Re-open video
          <input class="visually-hidden" type="file" accept="video/*,.mov,.mp4,.webm,.m4v" @change="reopen" />
        </label>
      </div>
      <!-- A Drive recording that is loading or unavailable. The page says which. -->
      <div v-else class="waiting" aria-hidden="true"><FontAwesomeIcon :icon="faFilm" /></div>
    </div>
    <div v-if="playable || !readOnly || $slots.tools" class="tools">
      <template v-if="playable">
        <button type="button" class="small" :disabled="!ready" aria-label="Back 5 seconds" @click="nudge(-5)"><FontAwesomeIcon :icon="faBackward" /> 5s</button>
        <button type="button" class="small" :disabled="!ready" aria-label="Forward 5 seconds" @click="nudge(5)">5s <FontAwesomeIcon :icon="faForward" /></button>
        <button type="button" class="small" :disabled="!ready" @click="seek(0)">Restart</button>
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
      <button v-if="!readOnly" type="button" class="small" @click="removeVideo">Remove video</button>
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
    <AppMessage v-if="error" tone="error" class="problem">{{ error }}</AppMessage>
    <div v-else-if="playable" class="caption">
      <template v-if="local">{{ local.name }} · {{ drive ? 'Playing from Drive' : 'local playback' }}</template>
      <template v-else-if="breakdown.video?.kind === 'youtube'">
        <a :href="breakdown.video.url" target="_blank" rel="noopener">{{ breakdown.video.url }}</a>
      </template>
    </div>
  </aside>
</template>

<style scoped>
.video-panel { overflow: hidden; min-width: 0; }
.stage { background: #151a18; }
.stage.mirrored video, .stage.mirrored .yt-wrap { transform: scaleX(-1); }
video { width: 100%; display: block; max-height: 65vh; }
.yt-wrap { position: relative; aspect-ratio: 16 / 9; }
.yt-host, .yt-host :deep(iframe) { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; }
.waiting { display: grid; place-items: center; min-height: 120px; color: #8b9a92; font-size: 26px; }
.reopen { color: #e6ece8; padding: 28px 22px; text-align: center; }
.reopen p { margin: 0 0 14px; font-size: 14px; }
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
.problem { margin: 0 12px 12px; }
.caption { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; padding: 0 12px 12px; }
@media (max-width: 850px) { video { max-height: 50vh; } }
</style>
