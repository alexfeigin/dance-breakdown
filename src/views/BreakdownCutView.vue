<script setup lang="ts">
import { useDriveView } from '../composables/driveView'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck, faPause, faPlay, faRotateLeft, faScissors } from '@fortawesome/free-solid-svg-icons'
import { cutsReplaced, findBreakdown, routeKey } from '../composables/store'
import { flash } from '../composables/flash'
import { formatTime } from '../lib/time'
import { addedCount, cut, cutKeyAction, skip, startSession, undo, type CutSession } from '../lib/cutting'
import VideoPanel from '../components/VideoPanel.vue'

/*
 * The cut screen: the video and one big area to cut in, filling the window with nothing to scroll,
 * so the place to tap never moves. Almost any key cuts, and so does a tap or click anywhere outside
 * the video and the buttons: you can keep your eyes on the dancing.
 */
const props = defineProps<{ id: string }>()
const router = useRouter()
const drive = useDriveView()
const breakdown = computed(() => drive?.plan ?? findBreakdown(props.id))
const patterns = computed(() => breakdown.value?.patterns ?? [])

const videoPanel = ref<InstanceType<typeof VideoPanel>>()
const ready = computed(() => Boolean(videoPanel.value?.ready))
const playing = computed(() => Boolean(videoPanel.value?.playing))
const zone = ref<HTMLElement>()

const session = ref<CutSession | null>(null)
watch(
  ready,
  isReady => {
    if (!isReady || session.value || !breakdown.value) return
    const started = startSession(breakdown.value.patterns)
    session.value = started.session
    videoPanel.value?.seek(started.seekTo)
  },
  { immediate: true },
)

const label = (i: number) => {
  const p = patterns.value[i]
  if (p) return `${i + 1}. ${p.title.trim() || 'Untitled'}`
  return session.value?.adding ? `${i + 1}. New pattern` : ''
}
const from = computed(() => (session.value && session.value.index > 0 ? label(session.value.index - 1) : 'Beginning'))
const to = computed(() => (session.value ? label(session.value.index) : ''))
const progress = computed(() => {
  const s = session.value
  if (!s) return ''
  return s.adding ? `${addedCount(s)} added` : `${s.index + 1} of ${patterns.value.length}`
})

/* Feedback for eyes that are on the video: a flash around it, a badge on it, and a buzz on phones. */
const pulse = ref(0)
const lastCut = ref<{ label: string; time: number } | null>(null)

function doCut() {
  const s = session.value
  const t = videoPanel.value?.getCurrentTime()
  if (!s || !breakdown.value || t == null) return
  const cutLabel = label(s.index)
  const more = cut(s, breakdown.value.patterns, t)
  lastCut.value = { label: cutLabel, time: t }
  pulse.value++
  navigator.vibrate?.(20)
  if (!more) finish('All pattern times set')
}
function doSkip() {
  const s = session.value
  if (s && breakdown.value && !skip(s, breakdown.value.patterns)) finish('All pattern times set')
}
function doUndo() {
  const s = session.value
  if (!s || !breakdown.value) return
  const rewindTo = undo(s, breakdown.value.patterns)
  if (rewindTo == null) return
  lastCut.value = null
  videoPanel.value?.seek(rewindTo)
}
/** Back to the editor, at the same point in the video. */
function finish(message?: string) {
  const s = session.value
  const n = s?.adding ? addedCount(s) : 0
  if (message) flash(message)
  else if (n) flash(`${n} ${n === 1 ? 'pattern' : 'patterns'} added. Name them when you're ready`)
  const t = videoPanel.value?.getCurrentTime()
  session.value = null
  if (drive) return drive.navigate('edit', t)
  void router.push({ name: 'breakdown', params: { id: breakdown.value ? routeKey(breakdown.value) : props.id }, query: t ? { t: t.toFixed(2) } : {} })
}

// Another tab changed the Segments or Cuts. Undo here refers to the earlier ones.
watch(cutsReplaced, changed => {
  if (drive || !breakdown.value || !changed.has(breakdown.value.id)) return
  flash('Cuts changed in another tab')
  back()
})

/* ---------- input ---------- */
const CONTROLS = '.video-panel, button, a, select, input, label, textarea'

function onKey(event: KeyboardEvent) {
  if ((event.target as HTMLElement).closest('input, textarea, select')) return
  const action = cutKeyAction(event)
  if (!action) return
  // Also keeps a focused button from being pressed by Enter.
  event.preventDefault()
  if (action === 'cut') doCut()
  else if (action === 'undo') doUndo()
  else if (action === 'done') finish()
  else videoPanel.value?.nudge(action === 'back' ? -5 : 5)
}
/** pointerdown rather than click: the cut lands as the finger touches, not when it lifts. */
function onPointerDown(event: PointerEvent) {
  if (event.pointerType === 'mouse' && event.button !== 0) return
  if ((event.target as HTMLElement).closest(CONTROLS)) return
  event.preventDefault()
  focusZone()
  doCut()
}

/*
 * Keep keyboard focus on the cut area, so keys keep cutting after the player or a button was used.
 * Without this, a click on the YouTube player sends every key into its frame instead.
 */
function focusZone() {
  zone.value?.focus({ preventScroll: true })
}
function onFocusIn(event: FocusEvent) {
  if ((event.target as HTMLElement).matches('video')) focusZone()
}
function onClickCapture(event: MouseEvent) {
  if ((event.target as HTMLElement).closest('button')) void nextTick(focusZone)
}
function onWindowBlur() {
  setTimeout(() => document.activeElement?.tagName === 'IFRAME' && focusZone(), 0)
}

onMounted(() => {
  focusZone()
  window.addEventListener('keydown', onKey)
  window.addEventListener('blur', onWindowBlur)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('blur', onWindowBlur)
})

function back() {
  if (drive) return drive.navigate('edit')
  void router.push({ name: 'breakdown', params: { id: breakdown.value ? routeKey(breakdown.value) : props.id } })
}
</script>

<template>
  <div class="cut-screen" @pointerdown="onPointerDown" @focusin="onFocusIn" @click.capture="onClickCapture" @change.capture="focusZone">
    <header class="cut-bar">
      <span class="title"><FontAwesomeIcon :icon="faScissors" /> <span class="wide-only">Cutting times</span><span v-if="progress" class="muted"><span class="wide-only"> · </span>{{ progress }}</span></span>
      <span class="bar-tools">
        <button v-if="breakdown?.video" type="button" class="small" :disabled="!ready" :aria-label="playing ? 'Pause' : 'Play'" @click="videoPanel?.togglePlay()">
          <FontAwesomeIcon :icon="playing ? faPause : faPlay" /> <span class="wide-only">{{ playing ? 'Pause' : 'Play' }}</span>
        </button>
        <button v-if="breakdown?.video" type="button" class="small" :disabled="!session?.undo.length" title="Undo the last cut (Backspace)" aria-label="Undo the last cut" @click="doUndo">
          <FontAwesomeIcon :icon="faRotateLeft" /> <span class="wide-only">Undo</span>
        </button>
        <button v-if="session && !session.adding" type="button" class="small" title="Keep this pattern's time and move on" @click="doSkip">Skip</button>
        <button type="button" class="small primary" title="Back to the editor (Esc)" @click="finish()"><FontAwesomeIcon :icon="faCheck" /> Done</button>
      </span>
    </header>

    <div v-if="!breakdown" class="missing"><div class="empty-state">
      This Breakdown doesn’t exist (it may have been deleted). <RouterLink to="/">Back to your Breakdowns</RouterLink>
    </div></div>
    <div v-else-if="!breakdown.video" class="missing"><div class="empty-state">
      <p>This Breakdown has no video to cut.</p>
      <button type="button" class="small" @click="back">Back to the editor</button>
    </div></div>

    <div v-else class="cut-body">
      <div class="video-wrap">
        <VideoPanel ref="videoPanel" :breakdown="breakdown" read-only class="cut-video" />
        <div v-if="pulse" :key="pulse" class="flash" aria-hidden="true" />
        <div v-if="lastCut" :key="`badge-${pulse}`" class="badge" aria-hidden="true">
          <FontAwesomeIcon :icon="faScissors" /> {{ lastCut.label }} · {{ formatTime(lastCut.time) }}
        </div>
      </div>

      <div ref="zone" class="zone" tabindex="-1" aria-live="polite">
        <div v-if="pulse" :key="pulse" class="zone-flash" aria-hidden="true" />
        <template v-if="session">
          <div class="step">
            <span class="from">{{ from }}</span>
            <span class="arrow" aria-hidden="true">→</span>
            <strong class="to">{{ to }}</strong>
          </div>
          <div class="big" aria-hidden="true"><FontAwesomeIcon :icon="faScissors" /></div>
          <p class="hint">
            <span class="touch-only">Tap anywhere here as each pattern starts</span>
            <span class="mouse-only">Press any key, or click here, as each pattern starts</span>
          </p>
          <p v-if="ready && !playing" class="paused">Paused <span class="mouse-only">· Space to play</span></p>
          <p class="keys mouse-only">Space play/pause · ← → 5 s · Backspace undo · Esc done</p>
          <p class="muted ends">{{ session.adding ? 'Each cut adds a blank pattern. Press Done at the end.' : 'Ends after the last pattern.' }}</p>
        </template>
        <p v-else class="muted">Waiting for the video…</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cut-screen {
  position: fixed;
  inset: 0;
  z-index: 50;
  background: var(--bg);
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  overflow: hidden;
  overscroll-behavior: none;
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
}
.cut-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--paper);
}
.title { flex: 1 1 auto; min-width: 0; font-weight: 700; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.title .muted { font-weight: 500; }
.bar-tools { display: flex; gap: 6px; flex: 0 0 auto; }
.missing { padding: 24px; }
.missing p { margin: 0 0 12px; }

/* Portrait: video on top, cut area under it. */
.cut-body {
  --video-max: 40dvh;
  min-height: 0;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  grid-template-columns: minmax(0, 1fr);
  gap: 10px;
  padding: 10px;
}
/* Landscape: video on the left, cut area on the right. */
@media (min-aspect-ratio: 1/1) and (min-width: 700px) {
  .cut-body {
    --video-max: calc(100dvh - 150px);
    grid-template-rows: minmax(0, 1fr);
    grid-template-columns: minmax(0, 1.5fr) minmax(240px, 1fr);
  }
}
.video-wrap { position: relative; min-height: 0; align-self: start; }
.cut-video :deep(video), .cut-video :deep(.yt-wrap) { max-height: var(--video-max); width: 100%; }
.cut-video :deep(.tools) { padding: 8px; gap: 6px; flex-wrap: nowrap; overflow-x: auto; }
.cut-video :deep(.caption) { padding: 0 8px 8px; }

.flash {
  position: absolute;
  inset: 0;
  border: 5px solid var(--accent);
  border-radius: var(--radius);
  pointer-events: none;
  animation: fade 0.45s ease-out forwards;
}
.badge {
  position: absolute;
  top: 10px;
  left: 10px;
  max-width: calc(100% - 20px);
  padding: 5px 10px;
  border-radius: 999px;
  background: var(--accent);
  color: #fff;
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  animation: fade 1.2s ease-in forwards;
}

.zone {
  position: relative;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 16px;
  text-align: center;
  border: 2px dashed var(--focus);
  border-radius: var(--radius);
  background: var(--accent-soft);
  cursor: pointer;
  outline: none;
}
.zone-flash { position: absolute; inset: 0; background: var(--accent); pointer-events: none; animation: fade-soft 0.35s ease-out forwards; }
.zone > *:not(.zone-flash) { position: relative; margin: 0; }
.step { display: flex; align-items: baseline; justify-content: center; gap: 8px; flex-wrap: wrap; font-size: 17px; }
.from { color: var(--muted); }
.arrow { color: var(--accent); }
.big { font-size: clamp(36px, 9vmin, 72px); color: var(--accent); line-height: 1; }
.hint { font-size: 16px; font-weight: 600; }
.paused { font-weight: 700; color: var(--accent-dark); }
.keys { font-size: 13px; color: var(--muted); }
.ends { font-size: 13px; }

/* Touch screens get the tap wording; mice and keyboards the key wording. */
.touch-only { display: none; }
@media (hover: none) and (pointer: coarse) {
  .touch-only { display: inline; }
  .mouse-only { display: none; }
}
@media (max-width: 480px) {
  .wide-only { display: none; }
  /* Room for the cut area: the file name is already known, and the tools fit on one line. */
  .cut-video :deep(.caption) { display: none; }
  .cut-video :deep(.tools button) { padding-inline: 7px; }
  .cut-video :deep(.speed) { font-size: 0; gap: 0; }
  .cut-video :deep(.speed select) { font-size: 13px; }
  .step { font-size: 15px; }
  .hint { font-size: 15px; }
}
@media (max-height: 560px), (max-width: 480px) {
  .ends { display: none; }
}

@keyframes fade { from { opacity: 1; } to { opacity: 0; } }
@keyframes fade-soft { from { opacity: 0.25; } to { opacity: 0; } }
</style>
