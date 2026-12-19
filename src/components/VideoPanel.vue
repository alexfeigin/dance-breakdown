<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { Plan } from '../lib/types'
import { formatTime } from '../lib/time'
import { loadYouTubeApi, type YTPlayer } from '../lib/youtubeApi'
import { getLocalVideo, releaseLocalVideo, setLocalVideo } from '../composables/localVideos'

const props = defineProps<{ plan: Plan }>()
const emit = defineEmits<{ loopCleared: [] }>()

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5]
const speed = ref(1)
const mirrored = ref(false)
const error = ref('')

const local = computed(() => (props.plan.video?.kind === 'local' ? getLocalVideo(props.plan.id) : null))
const youtubeId = computed(() => (props.plan.video?.kind === 'youtube' ? props.plan.video.videoId : null))
/** True when a player is actually showing something we can query. */
const ready = computed(() => Boolean(local.value || (youtubeId.value && ytReady.value)))

/* ---------- local <video> ---------- */
const videoEl = ref<HTMLVideoElement>()

function reopen(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  setLocalVideo(props.plan.id, file)
  props.plan.video = { kind: 'local', fileName: file.name }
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

/* ---------- A–B loop ---------- */
const loop = ref<{ start: number; end: number | null; label: string } | null>(null)
let loopTimer: ReturnType<typeof setInterval> | undefined
function setLoop(start: number, end: number | null, label: string) {
  loop.value = { start, end, label }
  seek(start)
  clearInterval(loopTimer)
  loopTimer = setInterval(() => {
    if (!loop.value) return
    const now = getCurrentTime()
    if (now == null) return
    const d = duration()
    const end = loop.value.end ?? (Number.isFinite(d) ? d - 0.3 : null)
    if (end != null && now >= end) seek(loop.value.start)
  }, 150)
}
function clearLoop() {
  loop.value = null
  clearInterval(loopTimer)
  emit('loopCleared')
}

function closeVideo() {
  clearLoop()
  releaseLocalVideo(props.plan.id)
  destroyYouTube()
  props.plan.video = null
}

watch(
  () => props.plan.video,
  () => {
    if (!props.plan.video) clearLoop()
  },
)
onBeforeUnmount(() => {
  clearInterval(loopTimer)
  destroyYouTube()
})

defineExpose({ getCurrentTime, seek, setLoop, clearLoop, ready, loop })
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
        @error="error = 'This video could not be played in this browser. Try another video format.'"
      />
      <div v-else-if="youtubeId" class="yt-wrap"><div ref="ytHost" class="yt-host" /></div>
      <div v-else-if="plan.video?.kind === 'local'" class="reopen">
        <p>
          This plan uses <strong>{{ plan.video.fileName }}</strong>. Local videos stay on your device, so it needs to
          be re-opened after a reload.
        </p>
        <label class="btn primary">
          Re-open video
          <input class="visually-hidden" type="file" accept="video/*,.mov,.mp4,.webm,.m4v" @change="reopen" />
        </label>
      </div>
    </div>
    <div class="tools">
      <button type="button" class="small" :disabled="!ready" @click="nudge(-5)">↶ 5s</button>
      <button type="button" class="small" :disabled="!ready" @click="nudge(5)">5s ↷</button>
      <button type="button" class="small" :disabled="!ready" @click="seek(0)">Restart</button>
      <label class="speed">
        Speed
        <select v-model.number="speed" aria-label="Playback speed">
          <option v-for="s in SPEEDS" :key="s" :value="s">{{ s }}×</option>
        </select>
      </label>
      <button type="button" class="small" :aria-pressed="mirrored" title="Flip horizontally, like a studio mirror" @click="mirrored = !mirrored">
        ⇋ Mirror
      </button>
      <button type="button" class="small" @click="closeVideo">Close video</button>
    </div>
    <div v-if="loop" class="loop">
      <span>
        🔁 Looping <strong>{{ loop.label }}</strong> · {{ formatTime(loop.start) }}–{{ loop.end != null ? formatTime(loop.end) : 'end' }}
      </span>
      <button type="button" class="small" @click="clearLoop">Stop loop</button>
    </div>
    <div class="caption">
      <template v-if="error">{{ error }}</template>
      <template v-else-if="local">{{ local.name }} · local playback, nothing is uploaded</template>
      <template v-else-if="plan.video?.kind === 'youtube'">
        <a :href="plan.video.url" target="_blank" rel="noopener">{{ plan.video.url }}</a>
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
.caption { font-size: 13px; color: var(--muted); overflow-wrap: anywhere; padding: 0 12px 12px; }
@media (max-width: 850px) { video { max-height: 50vh; } }
</style>
