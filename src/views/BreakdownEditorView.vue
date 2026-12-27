<script setup lang="ts">
import { ask } from '../composables/confirmation'
import { deleteLocal } from '../composables/deleting'
import { useDriveView } from '../composables/driveView'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { VueDraggable } from 'vue-draggable-plus'
import type { Pattern } from '../lib/types'
import { makePattern } from '../lib/seed'
import { fileSlug, formatBreakdown } from '../lib/markdown'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCheck, faCopy, faDownload, faEllipsis, faEye, faFileLines, faFilm, faFloppyDisk, faGear, faLink, faMusic, faPlus, faPrint, faRotateRight, faScissors, faTrashCan, faUpload,
} from '@fortawesome/free-solid-svg-icons'
import { canonicalYouTubeUrl, parseYouTube } from '../lib/youtube'
import { exportBreakdown, normalizeBpm } from '../lib/transfer'
import { copyText, downloadText } from '../lib/browser'
import { objectKey } from '../lib/objectKey'
import { addLibraryEntry, copyPattern, duplicateBreakdown, findBreakdown, isStored, nameSlug, patternFromLibrary, routeKey, state } from '../composables/store'
import { getLocalVideo, releaseLocalVideo, setLocalVideo } from '../composables/localVideos'
import { flash } from '../composables/flash'
import { settings } from '../composables/settings'
import PatternCard from '../components/PatternCard.vue'
import DropMenu from '../components/DropMenu.vue'
import VideoPanel from '../components/VideoPanel.vue'
import SaveToDrive from '../components/SaveToDrive.vue'
import CopyDialog from '../components/CopyDialog.vue'
import SlugDialog from '../components/SlugDialog.vue'
import AutoTextarea from '../components/AutoTextarea.vue'

const props = defineProps<{ id: string }>()
const router = useRouter()
const drive = useDriveView()
const breakdown = computed(() => drive?.plan ?? findBreakdown(props.id))

/* Bump updatedAt whenever content (anything except updatedAt) is edited here. A newer version from another tab is as stored. */
watch(
  () => !drive && breakdown.value && JSON.stringify([breakdown.value.title, breakdown.value.description, breakdown.value.song, breakdown.value.bpm, breakdown.value.video, breakdown.value.patterns]),
  (now, before) => {
    if (breakdown.value && before !== undefined && now !== before && !isStored(breakdown.value)) breakdown.value.updatedAt = Date.now()
  },
)

/* ---------- song ---------- */
const bpmText = computed({
  get: () => (breakdown.value?.bpm != null ? String(breakdown.value.bpm) : ''),
  set: (text: string) => {
    if (breakdown.value) breakdown.value.bpm = text.trim() ? normalizeBpm(text) : null
  },
})

/* ---------- description ---------- */
const showDescription = ref(false)
const descriptionVisible = computed(() => showDescription.value || Boolean(breakdown.value?.description.trim()))
const descriptionInput = ref<InstanceType<typeof AutoTextarea>>()
async function revealDescription() {
  showDescription.value = true
  await nextTick()
  descriptionInput.value?.focus()
}

/* ---------- pattern list operations ---------- */
const cardRefs = new Map<string, InstanceType<typeof PatternCard>>()
const compact = ref(false)
const removed = ref<{ pattern: Pattern; index: number; prevId?: string; nextId?: string } | null>(null)

async function focusPattern(pattern: Pattern, select = false) {
  await nextTick()
  document.querySelector(`[data-pattern-id="${pattern.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  cardRefs.get(pattern.id)?.focusTitle(select)
}

function addPattern(pattern: Pattern = makePattern(), index?: number) {
  if (!breakdown.value) return
  const list = breakdown.value.patterns
  list.splice(index ?? list.length, 0, pattern)
  compact.value = false
  void focusPattern(pattern, true)
  flash('Pattern added')
}
function movePattern(pattern: Pattern, delta: number) {
  const list = breakdown.value!.patterns
  const from = list.indexOf(pattern)
  const to = from + delta
  if (from < 0 || to < 0 || to >= list.length) return
  list.splice(from, 1)
  list.splice(to, 0, pattern)
  void focusPattern(pattern)
  flash('Order updated')
}
function removePattern(pattern: Pattern) {
  const list = breakdown.value!.patterns
  const index = list.indexOf(pattern)
  if (index < 0) return
  removed.value = { pattern, index, prevId: list[index - 1]?.id, nextId: list[index + 1]?.id }
  list.splice(index, 1)
  if (loopingId.value === pattern.id) videoPanel.value?.clearLoop()
  flash('Pattern removed')
}
function undoRemove() {
  if (!removed.value || !breakdown.value) return
  const list = breakdown.value.patterns
  const { pattern, index, prevId, nextId } = removed.value
  const nextIndex = list.findIndex(p => p.id === nextId)
  const prevIndex = list.findIndex(p => p.id === prevId)
  const target = nextIndex >= 0 ? nextIndex : prevIndex >= 0 ? prevIndex + 1 : Math.min(index, list.length)
  list.splice(target, 0, pattern)
  removed.value = null
  void focusPattern(pattern)
  flash('Pattern restored')
}
function saveToLibrary(pattern: Pattern) {
  const entry = addLibraryEntry(pattern.title)
  flash(entry ? `“${entry.name}” is in your Move Library` : 'Give the pattern a name first')
}

/* ---------- add-pattern menu with library search ---------- */
const librarySearch = ref('')
const libraryMatches = computed(() => {
  const q = librarySearch.value.trim().toLowerCase()
  return state.library.filter(e => !q || e.name.toLowerCase().includes(q))
})
function addFromSearch() {
  const first = libraryMatches.value[0]
  if (first) addPattern(patternFromLibrary(first))
  else if (librarySearch.value.trim()) addPattern(makePattern({ title: librarySearch.value.trim() }))
  librarySearch.value = ''
  addMenu.value?.close()
}
const addMenu = ref<InstanceType<typeof DropMenu>>()

/* ---------- video ---------- */
const videoPanel = ref<InstanceType<typeof VideoPanel>>()
const hasVideo = computed(() => Boolean(videoPanel.value?.ready))
const loopingId = ref<string | null>(null)
const youtubeDraft = ref('')
const youtubeError = ref('')
const videoMenu = ref<InstanceType<typeof DropMenu>>()

function openLocal(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || !breakdown.value) return
  if (setLocalVideo(breakdown.value.id, file)) {
    breakdown.value.video = { kind: 'local', fileName: file.name }
  }
  input.value = ''
  videoMenu.value?.close()
}
function loadYouTube() {
  const parsed = parseYouTube(youtubeDraft.value)
  if (!parsed || !breakdown.value) {
    youtubeError.value = 'That doesn’t look like a YouTube link.'
    return
  }
  releaseLocalVideo(breakdown.value.id)
  breakdown.value.video = { kind: 'youtube', url: canonicalYouTubeUrl(parsed), videoId: parsed.videoId }
  youtubeDraft.value = ''
  youtubeError.value = ''
  videoMenu.value?.close()
  if (parsed.start) setTimeout(() => videoPanel.value?.seek(parsed.start!, false), 1500)
}
/** Why the video of a Drive Breakdown can't be changed yet. Its button shows this, and says it when it is used anyway. */
const videoWaits = computed(() => {
  // A new one gets its video with the first save.
  if (!drive?.needsSave || (drive.isNew && !drive.saving)) return ''
  return drive.saving ? 'Saving. Try again in a moment.' : 'Save your edits first.'
})
function chooseDriveVideo() {
  if (videoWaits.value) return flash(videoWaits.value, 3500)
  videoPanel.value?.pause()
  drive!.chooseVideo()
}
const videoLabel = computed(() => {
  const v = breakdown.value?.video
  if (!v) return 'Add video'
  if (v.kind === 'youtube') return 'Video: YouTube'
  return getLocalVideo(breakdown.value!.id) ? 'Video: local file' : 'Video: re-open file'
})

/** Seconds a pattern's playback runs past the start of the next pattern. */
const LOOP_OVERLAP = 1.25
/** Play a pattern's stretch of the video, once or on repeat. */
function playPattern(pattern: Pattern, repeat: boolean) {
  if (pattern.timestamp == null || !breakdown.value) return
  const start = pattern.timestamp
  const later = breakdown.value.patterns.map(p => p.timestamp).filter((t): t is number => t != null && t > start)
  // Run a little past the next pattern's start so the transition into it is visible.
  const end = later.length ? Math.min(...later) + LOOP_OVERLAP : null
  const index = breakdown.value.patterns.indexOf(pattern)
  videoPanel.value?.setLoop(start, end, `${index + 1}. ${pattern.title || 'Untitled'}`, !repeat)
  loopingId.value = repeat ? pattern.id : null
}
function seekTo(pattern: Pattern) {
  // ▶ on the pattern already looping restarts it and keeps looping; otherwise play it once.
  if (loopingId.value === pattern.id && pattern.timestamp != null) videoPanel.value?.seek(pattern.timestamp)
  else playPattern(pattern, false)
}
/** 🔁 toggles: loop this pattern, or stop if it is already looping. */
function loopPattern(pattern: Pattern) {
  if (loopingId.value === pattern.id) videoPanel.value?.clearLoop()
  else playPattern(pattern, true)
}

/* ---------- cut times: on their own screen, so the place to tap never moves ---------- */
// Leaving the editor, also because another tab took editing over, withdraws the question.
const open = new AbortController()
onBeforeUnmount(() => open.abort())
async function clearCuts() {
  const plan = breakdown.value
  if (!plan || !await ask({
    title: 'Clear all Cuts?', action: 'Clear all Cuts', destructive: true,
    message: 'Remove every start time? Your Segments, notes and video will stay in place.',
  }, open.signal) || plan !== breakdown.value) return
  videoPanel.value?.clearLoop()
  for (const segment of plan.patterns) segment.timestamp = null
}

function openCutMode() {
  videoPanel.value?.clearLoop()
  if (drive) return drive.navigate('cut')
  router.push({ name: 'cut', params: { id: routeKey(breakdown.value!) } })
}

/* ---------- view mode, keeping the video position both ways (?t=seconds) ---------- */
function openViewMode() {
  const t = videoPanel.value?.getCurrentTime()
  if (drive) return drive.navigate('view', t)
  router.push({ name: 'view', params: { id: routeKey(breakdown.value!) }, query: t ? { t: t.toFixed(2) } : {} })
}
const resumeAt = drive?.position ?? Number(router.currentRoute.value.query.t)
if (resumeAt > 0) {
  watch(hasVideo, ready => ready && videoPanel.value?.seek(resumeAt, false), { once: true })
  if (!drive) router.replace({ query: {} })
}

/* ---------- URL: made from the title the first time it is named, then kept ---------- */
const slugDialog = ref<InstanceType<typeof SlugDialog>>()
/** Called when the title field is left; the URL then switches over (see App.vue), or Drive gets the title. */
function leaveTitle() {
  // Switching to another window also blurs the field, but it stays the active one.
  if (drive && document.activeElement !== titleInput.value?.el) drive.editingTitle(false)
  if (!drive && breakdown.value && nameSlug(breakdown.value)) flash('Breakdown URL set from its name')
}
onBeforeUnmount(() => drive ? drive.editingTitle(false) : breakdown.value && nameSlug(breakdown.value))

/* ---------- export ---------- */
const copyDialog = ref<InstanceType<typeof CopyDialog>>()
async function copyBreakdown() {
  const text = formatBreakdown(breakdown.value!)
  if (await copyText(text)) flash('Copied!')
  else copyDialog.value?.show(text)
}
function downloadMarkdown() {
  downloadText(fileSlug(breakdown.value!.title) + '.md', formatBreakdown(breakdown.value!), 'text/markdown')
}
function downloadJson() {
  downloadText(fileSlug(breakdown.value!.title) + '.json', JSON.stringify(exportBreakdown(breakdown.value!), null, 2), 'application/json')
}
function toggleAutoCapitalize() {
  settings.autoCapitalize = !settings.autoCapitalize
  flash(settings.autoCapitalize ? 'Auto-capitalize on' : 'Auto-capitalize off')
}
function openHandout() {
  if (drive) return drive.print()
  router.push({ name: 'print', params: { id: routeKey(breakdown.value!) } })
}
function duplicateThisBreakdown() {
  if (drive) return drive.duplicate()
  const copy = duplicateBreakdown(breakdown.value!)
  router.push({ name: 'breakdown', params: { id: routeKey(copy) } })
  flash('Breakdown duplicated')
}
async function deleteThisBreakdown() {
  if (breakdown.value && await deleteLocal(breakdown.value)) router.push({ name: 'breakdowns' })
}

const saver = ref<InstanceType<typeof SaveToDrive>>()

const vFocus = { mounted: (el: HTMLElement) => el.focus() }

/* Focus the title of a brand-new breakdown. */
const titleInput = ref<InstanceType<typeof AutoTextarea>>()
if (drive ? drive.startInTitle() : router.currentRoute.value.query.new) {
  nextTick(() => {
    titleInput.value?.focus()
    titleInput.value?.el?.select()
    if (!drive) router.replace({ query: {} })
  })
}
</script>

<template>
  <div v-if="!breakdown" class="page">
    <div class="empty-state">
      This Breakdown isn’t here. If it was deleted, look in the <RouterLink to="/trash">Trash</RouterLink>. <RouterLink to="/">Back to your Breakdowns</RouterLink>
    </div>
  </div>

  <template v-else>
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
            @focus="drive?.editingTitle(true)"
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
              <input v-model.lazy="bpmText" type="text" inputmode="numeric" aria-label="Tempo (BPM)" placeholder="—" />
              BPM
            </label>
          </div>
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
        </div>
        <div class="actions">
          <SaveToDrive v-if="!drive" ref="saver" :breakdown="breakdown" :saved="file => router.replace({ name: 'drive', params: { fileId: file.id } })" />
          <DropMenu v-if="!drive" ref="videoMenu" :label="videoLabel" align="right">
            <div class="menu-label">Local file</div>
            <label class="btn">
              <FontAwesomeIcon :icon="faUpload" fixed-width /> Open a video from this device…
              <input class="visually-hidden" type="file" accept="video/*,.mov,.mp4,.webm,.m4v" @change="openLocal" />
            </label>
            <div class="menu-divider" />
            <div class="menu-label">YouTube</div>
            <form class="yt-form" @submit.prevent="loadYouTube">
              <input v-model="youtubeDraft" type="url" placeholder="Paste a YouTube link" aria-label="YouTube link" />
              <button type="submit" class="primary small" data-keep-open="1">Load</button>
            </form>
            <p v-if="youtubeError" class="field-error yt-error" role="alert">{{ youtubeError }}</p>
          </DropMenu>

          <!-- Not `disabled`: it stays focused through an autosave, and a tap on it explains the wait. -->
          <button v-if="drive" class="drive-video" :aria-disabled="!!videoWaits" :aria-describedby="videoWaits ? 'video-waits' : undefined"
            :title="videoWaits || undefined" @click="chooseDriveVideo">
            <FontAwesomeIcon fixed-width :icon="!videoWaits ? faFilm : drive.saving ? faRotateRight : faFloppyDisk" :spin="drive.saving" />
            {{ breakdown.video ? 'Change video' : 'Add video' }}
          </button>
          <span v-if="videoWaits" id="video-waits" hidden>{{ videoWaits }}</span>
          <DropMenu ref="addMenu" label="+ Add pattern" align="right">
            <button type="button" @click="addPattern()"><FontAwesomeIcon :icon="faPlus" fixed-width /> Blank pattern</button>
            <div class="menu-divider" />
            <div class="menu-label">From your Move Library</div>
            <form class="search" @submit.prevent="addFromSearch">
              <input v-model="librarySearch" type="search" placeholder="Search or type a new name…" aria-label="Search Move Library" v-focus />
            </form>
            <button v-for="entry in libraryMatches" :key="entry.id" type="button" @click="addPattern(patternFromLibrary(entry))">
              {{ entry.name }}
            </button>
            <button v-if="!libraryMatches.length && librarySearch.trim()" type="button" @click="addFromSearch">
              + Add “{{ librarySearch.trim() }}”
            </button>
            <div class="menu-divider" />
            <RouterLink class="menu-link" to="/library"><FontAwesomeIcon :icon="faGear" fixed-width /> Manage Move Library</RouterLink>
          </DropMenu>

          <button type="button" class="view" title="Watch the video with each pattern's notes following along" @click="openViewMode">
            <FontAwesomeIcon :icon="faEye" /> View
          </button>

          <button type="button" class="copy" @click="copyBreakdown"><FontAwesomeIcon :icon="faCopy" /> Copy Breakdown</button>

          <DropMenu align="right" compact title="More">
            <template #label><FontAwesomeIcon :icon="faEllipsis" /><span class="visually-hidden">More</span></template>
            <button type="button" @click="downloadMarkdown"><FontAwesomeIcon :icon="faFileLines" fixed-width /> Download Markdown (.md)</button>
            <button type="button" @click="openHandout"><FontAwesomeIcon :icon="faPrint" fixed-width /> Printable handout</button>
            <button type="button" @click="downloadJson"><FontAwesomeIcon :icon="faDownload" fixed-width /> Export Breakdown file (.json)</button>
            <button v-if="!drive" type="button" @click="slugDialog?.show()"><FontAwesomeIcon :icon="faLink" fixed-width /> Edit URL…</button>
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
            <button type="button" :disabled="drive?.needsSave" :title="drive?.needsSave ? 'Save changes first' : undefined" @click="duplicateThisBreakdown"><FontAwesomeIcon :icon="faCopy" fixed-width /> Duplicate Breakdown</button>
            <button v-if="!drive" type="button" class="danger" :disabled="saver?.busy" :title="saver?.busy ? 'It is being saved to Google Drive.' : undefined" @click="deleteThisBreakdown"><FontAwesomeIcon :icon="faTrashCan" fixed-width /> Delete Breakdown</button>
            <button v-if="drive?.canDelete" class="danger" :disabled="drive.needsSave" :title="drive.needsSave ? 'Save changes first' : undefined" @click="drive.deleteDocument()">
              <FontAwesomeIcon :icon="faTrashCan" fixed-width /> Delete Breakdown
            </button>
          </DropMenu>
        </div>
      </div>
    </div>

    <main class="workspace page" :class="{ 'with-video': breakdown.video }">
      <VideoPanel v-if="breakdown.video" ref="videoPanel" :breakdown="breakdown" :read-only="!!drive" class="video-col" @loop-cleared="loopingId = null">
        <template #tools>
          <button
            type="button"
            class="small"
            :disabled="!hasVideo"
            :title="breakdown.patterns.length
              ? 'Play the video and tap at the start of each pattern'
              : 'Play the video and tap as each pattern starts: each tap adds a pattern'"
            @click="openCutMode"
          >
            <FontAwesomeIcon :icon="faScissors" /> Cut times
          </button>
        </template>
      </VideoPanel>

      <section class="editor" aria-label="Pattern sequence">
        <div class="sequence-toolbar">
          <div class="sequence-title">
            <h2>Sequence</h2>
            <span class="muted count">{{ breakdown.patterns.length }} {{ breakdown.patterns.length === 1 ? 'pattern' : 'patterns' }}</span>
          </div>
          <div class="sequence-tools">
            <button v-if="removed" type="button" class="small" @click="undoRemove">Undo removal</button>
            <button v-if="breakdown.patterns.length" type="button" class="small" :aria-pressed="compact" @click="compact = !compact">
              {{ compact ? 'Expand all' : 'Compact view' }}
            </button>
          </div>
        </div>

        <div v-if="!breakdown.patterns.length" class="empty-state">Your sequence is empty. Add a pattern to get started.</div>
        <VueDraggable
          v-model="breakdown.patterns"
          class="cards"
          :class="{ compact }"
          handle=".drag-handle"
          :animation="150"
          @end="(e: { oldIndex?: number; newIndex?: number }) => e.oldIndex !== e.newIndex && flash('Order updated')"
        >
          <PatternCard
            v-for="(pattern, index) in breakdown.patterns"
            :key="drive ? pattern.id : objectKey(pattern)"
            :ref="el => (el ? cardRefs.set(pattern.id, el as InstanceType<typeof PatternCard>) : cardRefs.delete(pattern.id))"
            :pattern="pattern"
            :index="index"
            :total="breakdown.patterns.length"
            :has-video="hasVideo"
            :looping="loopingId === pattern.id"
            @move="movePattern(pattern, $event)"
            @insert-below="addPattern(makePattern(), index + 1)"
            @duplicate="addPattern(copyPattern(pattern), index + 1)"
            @remove="removePattern(pattern)"
            @save-to-library="saveToLibrary(pattern)"
            @seek="seekTo(pattern)"
            @loop="loopPattern(pattern)"
          />
        </VueDraggable>
        <button type="button" class="dashed add-bottom" @click="addPattern()">+ Add pattern at end</button>
      </section>
    </main>
    <CopyDialog ref="copyDialog" />
    <SlugDialog v-if="!drive" ref="slugDialog" :breakdown="breakdown" />
  </template>
</template>

<style scoped>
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
.drive-video[aria-disabled='true'] { color: var(--muted); border-style: dashed; cursor: default; }
.drive-video[aria-disabled='true']:hover { border-color: var(--line); }
.actions { justify-content: flex-end; padding-top: 4px; }
.yt-form, .search { display: flex; gap: 6px; padding: 4px 6px 6px; }
.yt-form input, .search input { flex: 1; min-width: 0; font-size: 14px; }
.yt-form button { width: auto !important; flex: 0 0 auto; background: var(--accent) !important; color: #fff; justify-content: center !important; }
.yt-error { margin: 0 10px 6px; }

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
