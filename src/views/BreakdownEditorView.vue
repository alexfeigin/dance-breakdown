<script setup lang="ts">
import { ask } from '../composables/confirmation'
import { useOpenBreakdown } from '../composables/openBreakdown'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { VueDraggable } from 'vue-draggable-plus'
import type { Segment } from '../lib/breakdown/types'
import { makeSegment } from '../lib/breakdown/seed'
import { fileSlug, formatBreakdown } from '../lib/breakdown/markdown'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCheck, faCopy, faDownload, faEllipsis, faEye, faFileLines, faFilm, faFloppyDisk, faGear, faMusic, faPlus, faPrint, faScissors, faTrashCan,
} from '@fortawesome/free-solid-svg-icons'
import { exportBreakdown, normalizeBpm } from '../lib/breakdown/transfer'
import { copyText, downloadText } from '../lib/browser'
import { addMove, copySegment, segmentFromMove, state } from '../composables/store'
import { tell } from '../composables/messages'
import { settings } from '../composables/settings'
import SegmentCard from '../components/SegmentCard.vue'
import DropMenu from '../components/DropMenu.vue'
import VideoPanel from '../components/VideoPanel.vue'
import FieldProblem from '../components/FieldProblem.vue'
import CopyDialog from '../components/CopyDialog.vue'
import AutoTextarea from '../components/AutoTextarea.vue'
import { count, segmentTitle } from '../lib/wording'

const open = useOpenBreakdown()
const breakdown = computed(() => open.breakdown)

/* ---------- song ---------- */
/** What was typed, if it isn't a tempo. */
const wrongBpm = ref<string>()
const bpmText = computed({
  get: () => wrongBpm.value ?? (breakdown.value.bpm != null ? String(breakdown.value.bpm) : ''),
  set: (text: string) => {
    const bpm = text.trim() ? normalizeBpm(text) : null
    wrongBpm.value = text.trim() && bpm == null ? text : undefined
    if (wrongBpm.value === undefined) breakdown.value.bpm = bpm
  },
})

/* ---------- description ---------- */
const showDescription = ref(false)
const descriptionVisible = computed(() => showDescription.value || Boolean(breakdown.value.description.trim()))
const descriptionInput = ref<InstanceType<typeof AutoTextarea>>()
async function revealDescription() {
  showDescription.value = true
  await nextTick()
  descriptionInput.value?.focus()
}

/* ---------- Segment list operations ---------- */
const cardRefs = new Map<string, InstanceType<typeof SegmentCard>>()
const compact = ref(false)
const removed = ref<{ segment: Segment; index: number; prevId?: string; nextId?: string } | null>(null)

async function focusSegment(segment: Segment, select = false) {
  await nextTick()
  document.querySelector(`[data-segment-id="${segment.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  cardRefs.get(segment.id)?.focusTitle(select)
}

function addSegment(segment: Segment = makeSegment(), index?: number) {
  const list = breakdown.value.patterns
  list.splice(index ?? list.length, 0, segment)
  compact.value = false
  void focusSegment(segment, true)
  tell('Segment added')
}
function moveSegment(segment: Segment, delta: number) {
  const list = breakdown.value.patterns
  const from = list.indexOf(segment)
  const to = from + delta
  if (from < 0 || to < 0 || to >= list.length) return
  list.splice(from, 1)
  list.splice(to, 0, segment)
  void focusSegment(segment)
  tell('Order updated')
}
function removeSegment(segment: Segment) {
  const list = breakdown.value.patterns
  const index = list.indexOf(segment)
  if (index < 0) return
  removed.value = { segment, index, prevId: list[index - 1]?.id, nextId: list[index + 1]?.id }
  list.splice(index, 1)
  if (loopingId.value === segment.id) videoPanel.value?.clearLoop()
  tell('Segment removed')
}
function undoRemove() {
  if (!removed.value) return
  const list = breakdown.value.patterns
  const { segment, index, prevId, nextId } = removed.value
  const nextIndex = list.findIndex(p => p.id === nextId)
  const prevIndex = list.findIndex(p => p.id === prevId)
  const target = nextIndex >= 0 ? nextIndex : prevIndex >= 0 ? prevIndex + 1 : Math.min(index, list.length)
  list.splice(target, 0, segment)
  removed.value = null
  void focusSegment(segment)
  tell('Segment restored')
}
function saveToLibrary(segment: Segment) {
  const entry = addMove(segment.title)
  tell(entry ? `“${entry.name}” is in your Move Library` : 'Give the Segment a name first')
}

/* ---------- add-Segment menu with library search ---------- */
const librarySearch = ref('')
const libraryMatches = computed(() => {
  const q = librarySearch.value.trim().toLowerCase()
  return state.library.filter(e => !q || e.name.toLowerCase().includes(q))
})
function addFromSearch() {
  const first = libraryMatches.value[0]
  if (first) addSegment(segmentFromMove(first))
  else if (librarySearch.value.trim()) addSegment(makeSegment({ title: librarySearch.value.trim() }))
  librarySearch.value = ''
  addMenu.value?.close()
}
const addMenu = ref<InstanceType<typeof DropMenu>>()

/* ---------- Video ---------- */
const videoPanel = ref<InstanceType<typeof VideoPanel>>()
const hasVideo = computed(() => Boolean(videoPanel.value?.ready))
const loopingId = ref<string | null>(null)

function chooseVideo() {
  if (open.video.waits) return tell(open.video.waits)
  videoPanel.value?.pause()
  open.video.choose()
}

/** Seconds a Segment's playback runs past the start of the next Segment. */
const LOOP_OVERLAP = 1.25
/** Play a Segment's stretch of the Video, once or on repeat. */
function playSegment(segment: Segment, repeat: boolean) {
  if (segment.timestamp == null) return
  const start = segment.timestamp
  const later = breakdown.value.patterns.map(p => p.timestamp).filter((t): t is number => t != null && t > start)
  // Run a little past the next Segment's start so the transition into it is visible.
  const end = later.length ? Math.min(...later) + LOOP_OVERLAP : null
  const index = breakdown.value.patterns.indexOf(segment)
  videoPanel.value?.setLoop(start, end, `${index + 1}. ${segmentTitle(segment.title)}`, !repeat)
  loopingId.value = repeat ? segment.id : null
}
function seekTo(segment: Segment) {
  // ▶ on the Segment already looping restarts it and keeps looping; otherwise play it once.
  if (loopingId.value === segment.id && segment.timestamp != null) videoPanel.value?.seek(segment.timestamp)
  else playSegment(segment, false)
}
/** 🔁 toggles: loop this Segment, or stop if it is already looping. */
function loopSegment(segment: Segment) {
  if (loopingId.value === segment.id) videoPanel.value?.clearLoop()
  else playSegment(segment, true)
}

/* ---------- cut times: on their own screen, so the place to tap never moves ---------- */
// Leaving the editor, also because another tab took editing over, withdraws the question.
const page = new AbortController()
onBeforeUnmount(() => page.abort())
async function clearCuts() {
  const current = breakdown.value
  if (!await ask({
    title: 'Clear all Cuts?', action: 'Clear all Cuts', destructive: true,
    message: 'Remove every start time? Your Segments, notes and Video will stay in place.',
  }, page.signal) || current !== breakdown.value) return
  videoPanel.value?.clearLoop()
  for (const segment of current.patterns) segment.timestamp = null
}

function openCutMode() {
  videoPanel.value?.clearLoop()
  open.go('cut')
}

/* ---------- the Video starts where the other screen left it ---------- */
const startAt = open.startAt()
if (startAt > 0) watch(hasVideo, ready => ready && videoPanel.value?.seek(startAt, false), { once: true })

/** Called when the title field is left. Switching to another window also blurs it, but it stays the active one. */
function leaveTitle() {
  if (document.activeElement !== titleInput.value?.el) open.editingTitle(false)
}
onBeforeUnmount(() => open.editingTitle(false))

/* ---------- export ---------- */
const copyDialog = ref<InstanceType<typeof CopyDialog>>()
async function copyBreakdown() {
  const text = formatBreakdown(breakdown.value)
  if (await copyText(text)) tell('Copied!')
  else copyDialog.value?.show(text)
}
function downloadMarkdown() {
  downloadText(fileSlug(breakdown.value.title) + '.md', formatBreakdown(breakdown.value), 'text/markdown')
}
function downloadJson() {
  downloadText(fileSlug(breakdown.value.title) + '.json', JSON.stringify(exportBreakdown(breakdown.value), null, 2), 'application/json')
}
function toggleAutoCapitalize() {
  settings.autoCapitalize = !settings.autoCapitalize
  tell(settings.autoCapitalize ? 'Auto-capitalize on' : 'Auto-capitalize off')
}
const vFocus = { mounted: (el: HTMLElement) => el.focus() }

/* Focus the title of a brand-new Breakdown. */
const titleInput = ref<InstanceType<typeof AutoTextarea>>()
if (open.startInTitle()) {
  nextTick(() => {
    titleInput.value?.focus()
    titleInput.value?.el?.select()
  })
}
</script>

<template>
  <div>
    <div class="breakdown-header">
      <div class="breakdown-header-inner">
        <div class="title-block">
          <AutoTextarea
            ref="titleInput"
            v-model="breakdown.title"
            class="breakdown-title"
            :min-height="0"
            rows="1"
            aria-label="Breakdown title"
            placeholder="Breakdown title"
            @keydown.enter.prevent="titleInput?.el?.blur()"
            @focus="open.editingTitle(true)"
            @blur="leaveTitle"
          />
          <div class="song-row">
            <FontAwesomeIcon :icon="faMusic" class="note" />
            <input
              v-model="breakdown.song"
              class="song"
              type="text"
              aria-label="Song"
              placeholder="Song – artist"
              autocomplete="off"
            />
            <label class="bpm" title="Tempo in beats per minute">
              <input v-model.lazy="bpmText" type="text" inputmode="numeric" aria-label="Tempo (BPM)" placeholder="—"
                :aria-invalid="wrongBpm !== undefined" aria-describedby="bpm-problem" />
              BPM
            </label>
          </div>
          <FieldProblem id="bpm-problem" :text="wrongBpm === undefined ? '' : 'Type a tempo from 20 to 300 BPM.'" />
          <AutoTextarea
            v-if="descriptionVisible"
            ref="descriptionInput"
            v-model="breakdown.description"
            class="description"
            :min-height="36"
            tidy
            placeholder="What is this Breakdown for? A lesson, feedback for a student, learning a routine…"
            aria-label="Breakdown description"
            @blur="showDescription = false"
          />
          <button v-else type="button" class="add-description" @click="revealDescription">+ Add description</button>
          <slot name="status" />
        </div>
        <div class="actions">
          <slot name="actions" />
          <!-- Not `disabled`: it stays focused through an autosave, and a tap on it explains the wait. -->
          <button type="button" class="choose-video" :aria-disabled="!!open.video.waits" :aria-describedby="open.video.waits ? 'video-waits' : undefined"
            :title="open.video.waits" @click="chooseVideo">
            <FontAwesomeIcon fixed-width :icon="open.video.waits ? faFloppyDisk : faFilm" /> {{ breakdown.video ? 'Change Video' : 'Add Video' }}
          </button>
          <span v-if="open.video.waits" id="video-waits" hidden>{{ open.video.waits }}</span>
          <DropMenu ref="addMenu" label="+ Add Segment" align="right">
            <button type="button" @click="addSegment()"><FontAwesomeIcon :icon="faPlus" fixed-width /> Blank Segment</button>
            <div class="menu-divider" />
            <div class="menu-label">From your Move Library</div>
            <form class="search" @submit.prevent="addFromSearch">
              <input v-model="librarySearch" type="search" placeholder="Search or type a new name…" aria-label="Search Move Library" v-focus />
            </form>
            <button v-for="entry in libraryMatches" :key="entry.id" type="button" @click="addSegment(segmentFromMove(entry))">
              {{ entry.name }}
            </button>
            <button v-if="!libraryMatches.length && librarySearch.trim()" type="button" @click="addFromSearch">
              + Add “{{ librarySearch.trim() }}”
            </button>
            <div class="menu-divider" />
            <RouterLink class="menu-link" to="/library"><FontAwesomeIcon :icon="faGear" fixed-width /> Manage Move Library</RouterLink>
          </DropMenu>

          <button type="button" class="view" title="Watch the Video with each Segment's notes following along" @click="open.go('view', videoPanel?.getCurrentTime())">
            <FontAwesomeIcon :icon="faEye" /> View
          </button>

          <button type="button" class="copy" @click="copyBreakdown"><FontAwesomeIcon :icon="faCopy" /> Copy Breakdown</button>

          <DropMenu align="right" compact title="More">
            <template #label><FontAwesomeIcon :icon="faEllipsis" /><span class="visually-hidden">More</span></template>
            <button type="button" @click="downloadMarkdown"><FontAwesomeIcon :icon="faFileLines" fixed-width /> Download Markdown (.md)</button>
            <button type="button" @click="open.go('print', videoPanel?.getCurrentTime())"><FontAwesomeIcon :icon="faPrint" fixed-width /> Printable handout</button>
            <button type="button" @click="downloadJson"><FontAwesomeIcon :icon="faDownload" fixed-width /> Export Breakdown file (.json)</button>
            <slot name="more" />
            <div class="menu-divider" />
            <button
              type="button"
              role="menuitemcheckbox"
              :aria-checked="settings.autoCapitalize"
              title="When you leave a notes field: capitalise each sentence and a lone “i”"
              @click="toggleAutoCapitalize"
            >
              <FontAwesomeIcon :icon="faCheck" fixed-width :style="{ visibility: settings.autoCapitalize ? undefined : 'hidden' }" /> Auto-capitalize notes
            </button>
            <div class="menu-divider" />
            <button type="button" :disabled="!breakdown.patterns.some(p => p.timestamp != null)" @click="clearCuts"><FontAwesomeIcon :icon="faScissors" fixed-width /> Clear all Cuts</button>
            <button type="button" :disabled="!!open.unavailable.duplicate" :title="open.unavailable.duplicate" @click="open.duplicate()"><FontAwesomeIcon :icon="faCopy" fixed-width /> Duplicate Breakdown</button>
            <button v-if="open.canDelete" type="button" class="danger" :disabled="!!open.unavailable.delete" :title="open.unavailable.delete" @click="open.remove()"><FontAwesomeIcon :icon="faTrashCan" fixed-width /> Delete Breakdown</button>
          </DropMenu>
        </div>
      </div>
    </div>

    <main class="workspace page" :class="{ 'with-video': breakdown.video }">
      <VideoPanel v-if="breakdown.video" ref="videoPanel" class="video-col" @loop-cleared="loopingId = null">
        <template #tools>
          <button
            type="button"
            class="small"
            :disabled="!hasVideo"
            :title="breakdown.patterns.length
              ? 'Play the Video and tap at the start of each Segment'
              : 'Play the Video and tap as each Segment starts: each tap adds a Segment'"
            @click="openCutMode"
          >
            <FontAwesomeIcon :icon="faScissors" /> Cut times
          </button>
        </template>
      </VideoPanel>

      <section class="editor" aria-label="Segment sequence">
        <div class="sequence-toolbar">
          <div class="sequence-title">
            <h2>Sequence</h2>
            <span class="muted count">{{ count(breakdown.patterns.length, 'Segment') }}</span>
          </div>
          <div class="sequence-tools">
            <button v-if="removed" type="button" class="small" @click="undoRemove">Undo removal</button>
            <button v-if="breakdown.patterns.length" type="button" class="small" :aria-pressed="compact" @click="compact = !compact">
              {{ compact ? 'Expand all' : 'Compact view' }}
            </button>
          </div>
        </div>

        <div v-if="!breakdown.patterns.length" class="empty-state">Your sequence is empty. Add a Segment to get started.</div>
        <VueDraggable
          v-model="breakdown.patterns"
          class="cards"
          :class="{ compact }"
          handle=".drag-handle"
          :animation="150"
          @end="(e: { oldIndex?: number; newIndex?: number }) => e.oldIndex !== e.newIndex && tell('Order updated')"
        >
          <SegmentCard
            v-for="(segment, index) in breakdown.patterns"
            :key="open.segmentKey(segment)"
            :ref="el => (el ? cardRefs.set(segment.id, el as InstanceType<typeof SegmentCard>) : cardRefs.delete(segment.id))"
            :segment="segment"
            :index="index"
            :total="breakdown.patterns.length"
            :has-video="hasVideo"
            :looping="loopingId === segment.id"
            @move="moveSegment(segment, $event)"
            @insert-below="addSegment(makeSegment(), index + 1)"
            @duplicate="addSegment(copySegment(segment), index + 1)"
            @remove="removeSegment(segment)"
            @save-to-library="saveToLibrary(segment)"
            @seek="seekTo(segment)"
            @loop="loopSegment(segment)"
          />
        </VueDraggable>
        <button type="button" class="dashed add-bottom" @click="addSegment()">+ Add Segment at end</button>
      </section>
    </main>
    <CopyDialog ref="copyDialog" />
  </div>
</template>

<style scoped>
.choose-video[aria-disabled='true'] { color: var(--muted); border-style: dashed; cursor: default; }
.choose-video[aria-disabled='true']:hover { border-color: var(--line); }
.breakdown-header {
  background: var(--bg);
  border-bottom: 1px solid var(--line);
}
.breakdown-header-inner {
  max-width: 1260px;
  margin: auto;
  padding: 16px 24px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
}
.title-block { flex: 1; min-width: 0; display: grid; gap: 2px; }
.breakdown-title {
  font-size: clamp(20px, 3vw, 28px);
  font-weight: 700;
  letter-spacing: -0.03em;
  border: 0 !important;
  background: transparent !important;
  padding: 2px 6px !important;
  margin-left: -6px;
  min-width: 0;
  width: 100%;
  resize: none;
  line-height: 1.25;
  overflow: hidden;
}
.description {
  font-size: 14px;
  color: var(--muted);
  border-color: transparent;
  background: transparent;
  padding: 4px 6px;
  margin-left: -6px;
  resize: none;
}
.description:hover { border-color: var(--line); }
.song-row { display: flex; align-items: center; gap: 6px; margin: 2px 0 2px -6px; max-width: 560px; }
.note { color: var(--accent); font-size: 13px; margin-left: 6px; flex: 0 0 auto; }
.song-row input {
  border-color: transparent;
  background: transparent;
  padding: 3px 6px;
  font-size: 15px;
  font-weight: 600;
}
.song-row input:hover { border-color: var(--line); }
.song { flex: 1; min-width: 0; width: 0; }
.bpm { display: inline-flex; align-items: center; gap: 2px; font-size: 12px; font-weight: 650; color: var(--muted); flex: 0 0 auto; }
.bpm input { width: 52px; text-align: right; font-variant-numeric: tabular-nums; }
.add-description {
  justify-self: start;
  border: 0;
  background: transparent;
  color: var(--muted);
  font-weight: 500;
  font-size: 13px;
  padding: 2px 0;
}
.add-description:hover { color: var(--accent); }
.actions { justify-content: flex-end; padding-top: 4px; }
.search { display: flex; gap: 6px; padding: 4px 6px 6px; }
.search input { flex: 1; min-width: 0; font-size: 14px; }

.workspace { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; }
.workspace.with-video { grid-template-columns: minmax(0, 0.85fr) minmax(0, 1.15fr); align-items: start; }
.video-col { position: sticky; top: 72px; }
.editor { min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; }
.sequence-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.sequence-title { display: flex; align-items: baseline; gap: 9px; }
.sequence-title h2 { font-size: 17px; margin: 0; }
.count { font-size: 13px; }
.sequence-tools { display: flex; gap: 7px; flex-wrap: wrap; }
.sequence-tools [aria-pressed='true'] { background: var(--accent-soft); }
.cards { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px; min-width: 0; }
.add-bottom { justify-self: center; }

@media (max-width: 850px) {
  .workspace.with-video { grid-template-columns: 1fr; }
  .video-col { position: static; }
  .breakdown-header-inner { flex-direction: column; align-items: stretch; gap: 10px; }
  .actions { justify-content: flex-start; }
}
@media (max-width: 600px) {
  .breakdown-header-inner { padding: 12px 14px; }
  .actions { gap: 6px; }
  .actions > button, .actions :deep(summary) { padding-inline: 8px; }
  /* Without these icons, the menu stays on their line. */
  .copy svg, .view svg { display: none; }
  .actions :deep(.menu-panel) { left: 0; right: auto; }
}
</style>
