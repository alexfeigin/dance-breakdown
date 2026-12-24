<script setup lang="ts">
import { useDriveView } from '../composables/driveView'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronLeft, faChevronRight, faPause, faPen, faPlay } from '@fortawesome/free-solid-svg-icons'
import { findBreakdown, routeKey } from '../composables/store'
import { songLine } from '../lib/markdown'
import { formatTime } from '../lib/time'
import { nextStartAfter, patternAt } from '../lib/playhead'
import VideoPanel from '../components/VideoPanel.vue'

/*
 * View mode: the video with the current pattern's card under it. While the video plays the card
 * follows the playhead; once it is paused, the viewer can step through every pattern's notes.
 */
const props = defineProps<{ id: string }>()
const route = useRoute()
const router = useRouter()
const drive = useDriveView()
const breakdown = computed(() => drive?.plan ?? findBreakdown(props.id))
const patterns = computed(() => breakdown.value?.patterns ?? [])

const videoPanel = ref<InstanceType<typeof VideoPanel>>()
const ready = computed(() => Boolean(videoPanel.value?.ready))
const playing = computed(() => Boolean(videoPanel.value?.playing))

/* The playhead, polled: neither player reports time changes on its own often enough. */
const now = ref<number | null>(null)
const poll = setInterval(() => (now.value = videoPanel.value?.getCurrentTime() ?? null), 200)
onBeforeUnmount(() => clearInterval(poll))

/* Pick up where the editor was (?t=seconds). */
const startAt = drive?.position ?? Number(route.query.t)
watch(ready, isReady => {
  if (isReady && startAt > 0) videoPanel.value?.seek(startAt, false)
}, { once: true })

/** The pattern the video is in, following the playhead. */
const active = computed(() => (now.value == null ? null : patternAt(patterns.value, now.value)))
/** A pattern picked while paused; null means follow the video. */
const browsed = ref<number | null>(null)
const canBrowse = computed(() => !playing.value || !ready.value)
watch(playing, isPlaying => isPlaying && (browsed.value = null))

const shownIndex = computed(() => {
  const n = patterns.value.length
  if (!n) return null
  if (browsed.value != null && browsed.value < n) return browsed.value
  return active.value?.index ?? 0
})
const shown = computed(() => (shownIndex.value == null ? null : patterns.value[shownIndex.value]))
const following = computed(() => browsed.value == null || browsed.value === active.value?.index)
const upcoming = computed(() => following.value && Boolean(active.value?.upcoming))

function browse(delta: number) {
  if (shownIndex.value == null || !canBrowse.value) return
  const to = shownIndex.value + delta
  if (to >= 0 && to < patterns.value.length) browsed.value = to
}
function pick(index: number) {
  if (canBrowse.value) browsed.value = index
}
function playShown() {
  if (shown.value?.timestamp != null) videoPanel.value?.seek(shown.value.timestamp)
}

/* Progress through the current pattern, up to the next one's start. */
const nextStart = computed(() => (now.value == null ? null : nextStartAfter(patterns.value, now.value)))
const progress = computed(() => {
  const start = active.value && !active.value.upcoming ? patterns.value[active.value.index].timestamp : null
  if (now.value == null || start == null || nextStart.value == null) return null
  return Math.min(1, Math.max(0, (now.value - start) / (nextStart.value - start)))
})
const nextPattern = computed(() => {
  if (nextStart.value == null) return null
  const i = patterns.value.findIndex(p => p.timestamp === nextStart.value)
  return i >= 0 ? { index: i, pattern: patterns.value[i] } : null
})

const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map(l => l.trim().replace(/^[-*]\s+/, ''))
    .filter(Boolean)
const title = (i: number) => patterns.value[i]?.title.trim() || 'Untitled pattern'

/* Arrow keys step through patterns while paused (unless a control or the player has focus). */
function onKey(event: KeyboardEvent) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  if ((event.target as HTMLElement).closest('input, textarea, select, video, iframe, [contenteditable]')) return
  if (!canBrowse.value) return
  event.preventDefault()
  browse(event.key === 'ArrowLeft' ? -1 : 1)
}
window.addEventListener('keydown', onKey)
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))

function edit() {
  const t = videoPanel.value?.getCurrentTime()
  if (drive) return drive.navigate('edit', t)
  router.push({ name: 'breakdown', params: { id: breakdown.value ? routeKey(breakdown.value) : props.id }, query: t ? { t: t.toFixed(2) } : {} })
}
</script>

<template>
  <div v-if="!breakdown" class="page">
    <div class="empty-state">
      This Breakdown doesn’t exist (it may have been deleted). <RouterLink to="/">Back to your Breakdowns</RouterLink>
    </div>
  </div>

  <main v-else class="watch page">
    <header class="watch-head">
      <h1>{{ breakdown.title || 'Untitled Breakdown' }}</h1>
      <button v-if="!drive || drive.editable" type="button" class="small" @click="edit"><FontAwesomeIcon :icon="faPen" /> Edit Breakdown</button>
      <div v-if="songLine(breakdown) || breakdown.description" class="about">
        <p v-if="songLine(breakdown)" class="song">{{ songLine(breakdown) }}</p>
        <p v-if="breakdown.description" class="muted">{{ breakdown.description }}</p>
      </div>
    </header>

    <VideoPanel v-if="breakdown.video" ref="videoPanel" :breakdown="breakdown" read-only class="watch-video" />
    <div v-else class="empty-state no-video">
      This Breakdown has no video. {{ !drive || drive.editable ? 'Add one in the editor and the notes follow along.' : '' }}
      {{ !patterns.length ? '' : !drive || drive.editable ? 'Until then, step through the patterns below.' : 'Step through the patterns below.' }}
    </div>

    <div v-if="!patterns.length" class="empty-state">This Breakdown has no patterns yet.</div>

    <template v-else-if="shown && shownIndex != null">
      <div class="status-row" aria-live="polite">
        <!-- First, so that they stay in place while the buttons on the right come and go. -->
        <span class="nav">
          <button
            type="button"
            class="small icon-btn"
            :disabled="!canBrowse || shownIndex === 0"
            :title="canBrowse ? 'Previous pattern (←)' : 'Pause the video to browse'"
            aria-label="Previous pattern"
            @click="browse(-1)"
          >
            <FontAwesomeIcon :icon="faChevronLeft" />
          </button>
          <button
            type="button"
            class="small icon-btn"
            :disabled="!canBrowse || shownIndex === patterns.length - 1"
            :title="canBrowse ? 'Next pattern (→)' : 'Pause the video to browse'"
            aria-label="Next pattern"
            @click="browse(1)"
          >
            <FontAwesomeIcon :icon="faChevronRight" />
          </button>
        </span>
        <span class="state">
          <template v-if="ready && playing">
            <FontAwesomeIcon :icon="faPlay" class="state-icon" />
            {{ upcoming ? 'Up next' : 'Now playing' }}
          </template>
          <template v-else-if="ready">
            <FontAwesomeIcon :icon="faPause" class="state-icon" />
            {{ following ? (upcoming ? 'Paused · up next' : 'Paused') : 'Browsing' }}
          </template>
          <template v-else>Pattern</template>
          <span class="muted">· {{ shownIndex + 1 }} of {{ patterns.length }}</span>
        </span>
        <span v-if="ready && !following" class="nav browsing-actions">
          <button
            v-if="shown.timestamp != null"
            type="button"
            class="small"
            title="Play the video from this pattern"
            @click="playShown"
          >
            <FontAwesomeIcon :icon="faPlay" /> Play from here
          </button>
          <button type="button" class="small" @click="browsed = null">Back to video</button>
        </span>
      </div>

      <div v-if="breakdown.video" class="progress" :class="{ hidden: progress == null || !following }" aria-hidden="true">
        <div class="bar" :style="{ width: `${(progress ?? 0) * 100}%` }" />
      </div>

      <Transition name="swap" mode="out-in">
        <article :key="shown.id" class="card panel" :class="{ browsing: !following }">
          <h2>
            <span class="num">{{ shownIndex + 1 }}</span>
            <span class="card-title">{{ title(shownIndex) }}</span>
            <span v-if="shown.timestamp != null" class="time">{{ formatTime(shown.timestamp, false) }}</span>
          </h2>
          <ul v-if="lines(shown.notes).length" class="notes">
            <li v-for="(line, j) in lines(shown.notes)" :key="j">{{ line }}</li>
          </ul>
          <div
            v-if="shown.leaders.trim() || shown.followers.trim()"
            class="roles"
            :class="{ two: shown.leaders.trim() && shown.followers.trim() }"
          >
            <div v-if="shown.leaders.trim()" class="role"><strong>Leaders</strong><p>{{ shown.leaders.trim() }}</p></div>
            <div v-if="shown.followers.trim()" class="role"><strong>Followers</strong><p>{{ shown.followers.trim() }}</p></div>
          </div>
          <p v-if="!lines(shown.notes).length && !shown.leaders.trim() && !shown.followers.trim()" class="muted blank">
            No notes for this pattern.
          </p>
        </article>
      </Transition>

      <p v-if="ready && playing && nextPattern" class="muted up-next">
        Next: {{ nextPattern.index + 1 }}. {{ title(nextPattern.index) }} at {{ formatTime(nextPattern.pattern.timestamp!, false) }}
      </p>
      <p v-else-if="ready && playing" class="muted up-next">Pause the video to look through every pattern.</p>

      <nav class="strip" aria-label="All patterns">
        <button
          v-for="(p, i) in patterns"
          :key="p.id"
          type="button"
          class="chip"
          :class="{ current: i === active?.index && !active?.upcoming, shown: i === shownIndex, untimed: p.timestamp == null }"
          :disabled="!canBrowse"
          :title="`${i + 1}. ${title(i)}${p.timestamp != null ? ' · ' + formatTime(p.timestamp, false) : ''}`"
          :aria-current="i === shownIndex ? 'true' : undefined"
          @click="pick(i)"
        >
          {{ i + 1 }}
        </button>
      </nav>
    </template>
  </main>
</template>

<style scoped>
.watch { max-width: 960px; display: grid; gap: 12px; }
.watch-head { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 6px 16px; }
.watch-head h1 { overflow-wrap: anywhere; text-wrap: balance; font-size: clamp(20px, 3vw, 26px); margin: 0; line-height: 1.25; }
.about { grid-column: 1 / -1; overflow-wrap: anywhere; }
.about p { margin: 0; max-width: 70ch; }
.about p + p { margin-top: 4px; }
.about .muted { font-size: 15px; }
.song { font-size: 14px; font-weight: 600; }
/* Keep the card in view under the video. */
.watch-video :deep(video) { max-height: 44vh; }
.watch-video :deep(.yt-wrap) { max-height: 44vh; width: 100%; }
.no-video { padding: 18px 20px; }

.status-row { display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; margin-top: 4px; }
.state { font-weight: 700; font-size: 14px; display: inline-flex; align-items: center; gap: 6px; }
.state .muted { font-weight: 500; }
.state-icon { font-size: 11px; color: var(--accent); }
.nav { display: inline-flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.browsing-actions { margin-left: auto; }
.icon-btn { width: 32px; height: 32px; padding-left: 0; padding-right: 0; }

.progress { height: 3px; background: var(--line); border-radius: 2px; overflow: hidden; margin-top: -4px; }
.progress.hidden { visibility: hidden; }
.bar { height: 100%; background: var(--accent); transition: width 0.2s linear; }

.card { padding: 18px 22px; min-height: 140px; }
.card.browsing { box-shadow: 0 0 0 2px var(--focus); }
.card h2 { display: flex; align-items: center; gap: 10px; margin: 0 0 10px; font-size: 20px; line-height: 1.3; }
.card-title { flex: 1; min-width: 0; }
.num {
  width: 32px;
  height: 32px;
  flex: 0 0 32px;
  background: var(--accent-soft);
  color: var(--accent);
  border-radius: 8px;
  display: grid;
  place-items: center;
  font-size: 15px;
}
.time { font-size: 13px; font-weight: 600; color: var(--muted); font-variant-numeric: tabular-nums; }
.notes { margin: 0; padding-left: 22px; font-size: 16px; }
.notes li + li { margin-top: 3px; }
.roles { display: grid; gap: 12px; margin-top: 14px; }
.roles.two { grid-template-columns: 1fr 1fr; }
.role { background: var(--bg); border-radius: 8px; padding: 10px 12px; min-width: 0; }
.role strong { font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--accent); }
.role p { margin: 4px 0 0; white-space: pre-line; font-size: 15px; }
.blank { margin: 0; font-size: 14px; }
.up-next { margin: 0; font-size: 13px; }

.strip { display: flex; flex-wrap: wrap; gap: 5px; }
.chip {
  min-width: 32px;
  height: 28px;
  padding: 0 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--muted);
}
.chip:disabled { opacity: 1; cursor: default; }
.chip.untimed { border-style: dashed; }
.chip.current { color: var(--accent); background: var(--accent-soft); }
.chip.shown { border-color: var(--accent); color: var(--accent); }

.swap-enter-active, .swap-leave-active { transition: opacity 0.15s ease; }
.swap-enter-from, .swap-leave-to { opacity: 0; }

@media (max-width: 600px) {
  .card { padding: 14px; }
  .roles.two { grid-template-columns: 1fr; }
  .watch-video :deep(video), .watch-video :deep(.yt-wrap) { max-height: 40vh; }
}
</style>
