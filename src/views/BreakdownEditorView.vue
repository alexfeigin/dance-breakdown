<script setup lang="ts">
import { ask } from '../composables/confirmation'
import { useBreakdownInEditor } from '../composables/openBreakdown'
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { VueDraggable } from 'vue-draggable-plus'
import type { Segment } from '../lib/breakdown/types'
import { copySegment, makeSegment } from '../lib/breakdown/seed'
import { formatBreakdown } from '../lib/breakdown/markdown'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCheck, faCopy, faDownload, faEllipsis, faEye, faFileLines, faFilm, faFloppyDisk, faMusic, faPrint, faScissors, faTrashCan,
} from '@fortawesome/free-solid-svg-icons'
import { normalizeBpm } from '../lib/breakdown/transfer'
import { copyText } from '../lib/browser'
import { addMove } from '../composables/moveLibrary'
import { tell } from '../composables/messages'
import { settings } from '../composables/settings'
import AddSegmentMenu from '../components/AddSegmentMenu.vue'
import SegmentCard from '../components/SegmentCard.vue'
import DropMenu from '../components/DropMenu.vue'
import VideoPanel from '../components/VideoPanel.vue'
import FieldProblem from '../components/FieldProblem.vue'
import CopyDialog from '../components/CopyDialog.vue'
import AutoTextarea from '../components/AutoTextarea.vue'
import { count } from '../lib/wording'
import { downloadBreakdown, downloadMarkdown } from '../lib/breakdown/downloads'
import { useLifetime } from '../composables/lifetime'
import { useSegmentList } from '../composables/segmentList'
import { useSegmentPlayback } from '../composables/segmentPlayback'

const open = useBreakdownInEditor()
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
const descriptionInput = useTemplateRef('descriptionInput')
async function revealDescription() {
  showDescription.value = true
  await nextTick()
  descriptionInput.value?.focus()
}

/* ---------- Segments ---------- */
const cardRefs = new Map<string, InstanceType<typeof SegmentCard>>()
const compact = ref(false)
async function focusSegment(segment: Segment, select = false) {
  await nextTick()
  cardRefs.get(segment.id)?.show(select)
}

const { add, move, remove, removed, undoRemove } = useSegmentList(() => breakdown.value.patterns, focusSegment)
function addSegment(segment?: Segment, index?: number) {
  compact.value = false
  add(segment, index)
}
function removeSegment(segment: Segment) {
  remove(segment)
  if (loopingId.value === segment.id) videoPanel.value?.clearLoop()
}
function saveToLibrary(segment: Segment) {
  const entry = addMove(segment.title)
  tell(entry ? `“${entry.name}” is in your Move Library` : 'Give the Segment a name first')
}

/* ---------- Video ---------- */
const videoPanel = useTemplateRef('videoPanel')
const hasVideo = computed(() => Boolean(videoPanel.value?.ready))
const { loopingId, play, toggleLoop, loopEnded } = useSegmentPlayback(() => breakdown.value.patterns, videoPanel)
function chooseVideo() {
  if (open.video.waits) return tell(open.video.waits)
  videoPanel.value?.pause()
  open.video.choose()
}

/* ---------- cut times: on their own screen, so the place to tap never moves ---------- */
// Leaving the editor, also because another tab took editing over, withdraws the question.
const lifetime = useLifetime()
async function clearCuts() {
  const current = breakdown.value
  if (!await ask({
    title: 'Clear all Cuts?', action: 'Clear all Cuts', destructive: true,
    message: 'Remove every start time? Your Segments, notes and Video will stay in place.',
  }, lifetime) || current !== breakdown.value) return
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
const copyDialog = useTemplateRef('copyDialog')
async function copyBreakdown() {
  const text = formatBreakdown(breakdown.value)
  if (await copyText(text)) tell('Copied!')
  else copyDialog.value?.show(text)
}
function toggleAutoCapitalize() {
  settings.autoCapitalize = !settings.autoCapitalize
  tell(settings.autoCapitalize ? 'Auto-capitalize on' : 'Auto-capitalize off')
}
/* Focus the title of a brand-new Breakdown. */
const titleInput = useTemplateRef('titleInput')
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
          <AddSegmentMenu @add="addSegment" />

          <button type="button" class="view" title="Watch the Video with each Segment's notes following along" @click="open.go('view', videoPanel?.getCurrentTime())">
            <FontAwesomeIcon :icon="faEye" /> View
          </button>

          <button type="button" class="copy" @click="copyBreakdown"><FontAwesomeIcon :icon="faCopy" /> Copy Breakdown</button>

          <DropMenu align="right" compact title="More">
            <template #label><FontAwesomeIcon :icon="faEllipsis" /><span class="visually-hidden">More</span></template>
            <button type="button" @click="downloadMarkdown(breakdown)"><FontAwesomeIcon :icon="faFileLines" fixed-width /> Download Markdown (.md)</button>
            <button type="button" @click="open.go('print', videoPanel?.getCurrentTime())"><FontAwesomeIcon :icon="faPrint" fixed-width /> Printable handout</button>
            <button type="button" @click="downloadBreakdown(breakdown)"><FontAwesomeIcon :icon="faDownload" fixed-width /> Export Breakdown file (.json)</button>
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
      <VideoPanel v-if="breakdown.video" ref="videoPanel" class="video-col" @loop-cleared="loopEnded">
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
            @edit="Object.assign(segment, $event)"
            @move="move(segment, $event)"
            @insert-below="addSegment(makeSegment(), index + 1)"
            @duplicate="addSegment(copySegment(segment), index + 1)"
            @remove="removeSegment(segment)"
            @save-to-library="saveToLibrary(segment)"
            @seek="play(segment)"
            @loop="toggleLoop(segment)"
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
