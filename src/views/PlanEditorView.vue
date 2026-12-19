<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { VueDraggable } from 'vue-draggable-plus'
import type { Pattern } from '../lib/types'
import { makePattern } from '../lib/seed'
import { fileSlug, formatPlan } from '../lib/markdown'
import { formatTime } from '../lib/time'
import { canonicalYouTubeUrl, parseYouTube } from '../lib/youtube'
import { exportPlan, normalizeBpm } from '../lib/transfer'
import { copyText, downloadText } from '../lib/browser'
import { addLibraryEntry, copyPattern, deletePlan, duplicatePlan, findPlan, patternFromLibrary, state } from '../composables/store'
import { getLocalVideo, releaseLocalVideo, setLocalVideo } from '../composables/localVideos'
import { flash } from '../composables/flash'
import { settings } from '../composables/settings'
import PatternCard from '../components/PatternCard.vue'
import DropMenu from '../components/DropMenu.vue'
import VideoPanel from '../components/VideoPanel.vue'
import CopyDialog from '../components/CopyDialog.vue'
import AutoTextarea from '../components/AutoTextarea.vue'

const props = defineProps<{ id: string }>()
const router = useRouter()
const plan = computed(() => findPlan(props.id))

/* Bump updatedAt whenever content (anything except updatedAt) changes. */
watch(
  () => plan.value && JSON.stringify([plan.value.title, plan.value.description, plan.value.song, plan.value.bpm, plan.value.video, plan.value.patterns]),
  (now, before) => {
    if (plan.value && before !== undefined && now !== before) plan.value.updatedAt = Date.now()
  },
)

/* ---------- song ---------- */
const bpmText = computed({
  get: () => (plan.value?.bpm != null ? String(plan.value.bpm) : ''),
  set: (text: string) => {
    if (plan.value) plan.value.bpm = text.trim() ? normalizeBpm(text) : null
  },
})

/* ---------- description ---------- */
const showDescription = ref(false)
const descriptionVisible = computed(() => showDescription.value || Boolean(plan.value?.description.trim()))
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
  if (!plan.value) return
  const list = plan.value.patterns
  list.splice(index ?? list.length, 0, pattern)
  compact.value = false
  void focusPattern(pattern, true)
  flash('Pattern added')
}
function movePattern(pattern: Pattern, delta: number) {
  const list = plan.value!.patterns
  const from = list.indexOf(pattern)
  const to = from + delta
  if (from < 0 || to < 0 || to >= list.length) return
  list.splice(from, 1)
  list.splice(to, 0, pattern)
  void focusPattern(pattern)
  flash('Order updated')
}
function removePattern(pattern: Pattern) {
  const list = plan.value!.patterns
  const index = list.indexOf(pattern)
  if (index < 0) return
  removed.value = { pattern, index, prevId: list[index - 1]?.id, nextId: list[index + 1]?.id }
  list.splice(index, 1)
  if (loopingId.value === pattern.id) videoPanel.value?.clearLoop()
  flash('Pattern removed')
}
function undoRemove() {
  if (!removed.value || !plan.value) return
  const list = plan.value.patterns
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
  const entry = addLibraryEntry(pattern.title, pattern.notes)
  flash(entry ? `“${entry.name}” is in your library` : 'Give the pattern a name first')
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
  if (!file || !plan.value) return
  setLocalVideo(plan.value.id, file)
  plan.value.video = { kind: 'local', fileName: file.name }
  input.value = ''
  videoMenu.value?.close()
}
function loadYouTube() {
  const parsed = parseYouTube(youtubeDraft.value)
  if (!parsed || !plan.value) {
    youtubeError.value = 'That doesn’t look like a YouTube link.'
    return
  }
  releaseLocalVideo(plan.value.id)
  plan.value.video = { kind: 'youtube', url: canonicalYouTubeUrl(parsed), videoId: parsed.videoId }
  youtubeDraft.value = ''
  youtubeError.value = ''
  videoMenu.value?.close()
  if (parsed.start) setTimeout(() => videoPanel.value?.seek(parsed.start!, false), 1500)
}
const videoLabel = computed(() => {
  const v = plan.value?.video
  if (!v) return 'Add video'
  if (v.kind === 'youtube') return 'Video: YouTube'
  return getLocalVideo(plan.value!.id) ? 'Video: local file' : 'Video: re-open file'
})

function markTime(pattern: Pattern) {
  const t = videoPanel.value?.getCurrentTime()
  if (t == null) return
  pattern.timestamp = Math.floor(t)
  flash(`Marked at ${formatTime(pattern.timestamp)}`)
}
function seekTo(pattern: Pattern) {
  if (pattern.timestamp != null) videoPanel.value?.seek(pattern.timestamp)
}
function loopPattern(pattern: Pattern) {
  if (pattern.timestamp == null || !plan.value) return
  const start = pattern.timestamp
  const later = plan.value.patterns.map(p => p.timestamp).filter((t): t is number => t != null && t > start)
  const end = later.length ? Math.min(...later) : null
  const index = plan.value.patterns.indexOf(pattern)
  videoPanel.value?.setLoop(start, end, `${index + 1}. ${pattern.title || 'Untitled'}`)
  loopingId.value = pattern.id
}

/* ---------- export ---------- */
const copyDialog = ref<InstanceType<typeof CopyDialog>>()
async function copyPlan() {
  const text = formatPlan(plan.value!)
  if (await copyText(text)) flash('Copied!')
  else copyDialog.value?.show(text)
}
function downloadMarkdown() {
  downloadText(fileSlug(plan.value!.title) + '.md', formatPlan(plan.value!), 'text/markdown')
}
function downloadJson() {
  downloadText(fileSlug(plan.value!.title) + '.json', JSON.stringify(exportPlan(plan.value!), null, 2), 'application/json')
}
function toggleAutoCapitalize() {
  settings.autoCapitalize = !settings.autoCapitalize
  flash(settings.autoCapitalize ? 'Auto-capitalize on' : 'Auto-capitalize off')
}
function duplicateThisPlan() {
  const copy = duplicatePlan(plan.value!)
  router.push({ name: 'plan', params: { id: copy.id } })
  flash('Plan duplicated')
}
function deleteThisPlan() {
  if (!confirm(`Delete “${plan.value!.title}”? This can’t be undone. Export it first if you want a backup.`)) return
  releaseLocalVideo(plan.value!.id)
  deletePlan(plan.value!)
  router.push({ name: 'plans' })
  flash('Plan deleted')
}

const vFocus = { mounted: (el: HTMLElement) => el.focus() }

/* Focus the title of a brand-new plan. */
const titleInput = ref<InstanceType<typeof AutoTextarea>>()
if (router.currentRoute.value.query.new) {
  nextTick(() => {
    titleInput.value?.focus()
    titleInput.value?.el?.select()
    router.replace({ query: {} })
  })
}
</script>

<template>
  <div v-if="!plan" class="page">
    <div class="empty-state">
      This plan doesn’t exist (it may have been deleted). <RouterLink to="/">Back to your plans</RouterLink>
    </div>
  </div>

  <template v-else>
    <div class="plan-header">
      <div class="plan-header-inner">
        <div class="title-block">
          <AutoTextarea
            ref="titleInput"
            v-model="plan.title"
            class="plan-title"
            :min-height="0"
            rows="1"
            aria-label="Plan title"
            placeholder="Lesson plan title"
            @keydown.enter.prevent
          />
          <div class="song-row">
            <span class="note" aria-hidden="true">♪</span>
            <input
              v-model="plan.song"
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
            v-model="plan.description"
            class="description"
            :min-height="36"
            tidy
            placeholder="What is this lesson about? Level, focus, music…"
            aria-label="Plan description"
            @blur="showDescription = false"
          />
          <button v-else type="button" class="add-description" @click="revealDescription">+ Add description</button>
        </div>
        <div class="actions">
          <DropMenu ref="videoMenu" :label="videoLabel" align="right">
            <div class="menu-label">Local file</div>
            <label class="btn file-option">
              Open a video from this device…
              <input class="visually-hidden" type="file" accept="video/*,.mov,.mp4,.webm,.m4v" @change="openLocal" />
            </label>
            <div class="menu-divider" />
            <div class="menu-label">YouTube</div>
            <form class="yt-form" @submit.prevent="loadYouTube">
              <input v-model="youtubeDraft" type="url" placeholder="Paste a YouTube link" aria-label="YouTube link" />
              <button type="submit" class="primary small" data-keep-open="1">Load</button>
            </form>
            <p v-if="youtubeError" class="yt-error">{{ youtubeError }}</p>
          </DropMenu>

          <DropMenu ref="addMenu" label="+ Add pattern" align="right">
            <button type="button" @click="addPattern()">Blank pattern</button>
            <div class="menu-divider" />
            <div class="menu-label">From your library</div>
            <form class="search" @submit.prevent="addFromSearch">
              <input v-model="librarySearch" type="search" placeholder="Search or type a new name…" aria-label="Search pattern library" v-focus />
            </form>
            <button v-for="entry in libraryMatches" :key="entry.id" type="button" @click="addPattern(patternFromLibrary(entry))">
              {{ entry.name }}
            </button>
            <button v-if="!libraryMatches.length && librarySearch.trim()" type="button" @click="addFromSearch">
              + Add “{{ librarySearch.trim() }}”
            </button>
            <div class="menu-divider" />
            <RouterLink class="menu-link" to="/library">Manage library →</RouterLink>
          </DropMenu>

          <button type="button" class="primary" @click="copyPlan">Copy plan</button>

          <DropMenu label="More" align="right">
            <button type="button" @click="downloadMarkdown">Download Markdown (.md)</button>
            <button type="button" @click="router.push({ name: 'print', params: { id: plan.id } })">Printable handout</button>
            <button type="button" @click="downloadJson">Export plan file (.json)</button>
            <div class="menu-divider" />
            <button
              type="button"
              role="menuitemcheckbox"
              :aria-checked="settings.autoCapitalize"
              title="When you leave a notes field: capitalise each sentence and a lone “i”"
              @click="toggleAutoCapitalize"
            >
              {{ settings.autoCapitalize ? '✓' : '　' }} Auto-capitalize notes
            </button>
            <div class="menu-divider" />
            <button type="button" @click="duplicateThisPlan">Duplicate plan</button>
            <button type="button" class="danger" @click="deleteThisPlan">Delete plan</button>
          </DropMenu>
        </div>
      </div>
    </div>

    <main class="workspace page" :class="{ 'with-video': plan.video }">
      <VideoPanel v-if="plan.video" ref="videoPanel" :plan="plan" class="video-col" @loop-cleared="loopingId = null" />

      <section class="editor" aria-label="Pattern sequence">
        <div class="sequence-toolbar">
          <div class="sequence-title">
            <h2>Sequence</h2>
            <span class="muted count">{{ plan.patterns.length }} {{ plan.patterns.length === 1 ? 'pattern' : 'patterns' }}</span>
          </div>
          <div class="sequence-tools">
            <button v-if="removed" type="button" class="small" @click="undoRemove">Undo removal</button>
            <button type="button" class="small" :aria-pressed="compact" @click="compact = !compact">
              {{ compact ? 'Expand all' : 'Compact view' }}
            </button>
          </div>
        </div>

        <div v-if="!plan.patterns.length" class="empty-state">Your sequence is empty. Add a pattern to get started.</div>
        <VueDraggable
          v-model="plan.patterns"
          class="cards"
          :class="{ compact }"
          handle=".drag-handle"
          :animation="150"
          @end="(e: { oldIndex?: number; newIndex?: number }) => e.oldIndex !== e.newIndex && flash('Order updated')"
        >
          <PatternCard
            v-for="(pattern, index) in plan.patterns"
            :key="pattern.id"
            :ref="el => (el ? cardRefs.set(pattern.id, el as InstanceType<typeof PatternCard>) : cardRefs.delete(pattern.id))"
            :pattern="pattern"
            :index="index"
            :total="plan.patterns.length"
            :has-video="hasVideo"
            :looping="loopingId === pattern.id"
            @move="movePattern(pattern, $event)"
            @insert-below="addPattern(makePattern(), index + 1)"
            @duplicate="addPattern(copyPattern(pattern), index + 1)"
            @remove="removePattern(pattern)"
            @save-to-library="saveToLibrary(pattern)"
            @mark-time="markTime(pattern)"
            @seek="seekTo(pattern)"
            @loop="loopPattern(pattern)"
          />
        </VueDraggable>
        <button type="button" class="dashed add-bottom" @click="addPattern()">+ Add pattern at end</button>
      </section>
    </main>
    <CopyDialog ref="copyDialog" />
  </template>
</template>

<style scoped>
.plan-header {
  background: var(--bg);
  border-bottom: 1px solid var(--line);
}
.plan-header-inner {
  max-width: 1260px;
  margin: auto;
  padding: 16px 24px;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
}
.title-block { flex: 1; min-width: 0; display: grid; gap: 2px; }
.plan-title {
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
.note { color: var(--accent); font-size: 16px; width: 18px; text-align: center; flex: 0 0 auto; }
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
.actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; justify-content: flex-end; padding-top: 4px; }
.file-option { width: 100%; justify-content: flex-start; border: 0; font-weight: 500; padding: 8px 10px; }
.file-option:hover { background: var(--hover); }
.yt-form, .search { display: flex; gap: 6px; padding: 4px 6px 6px; }
.yt-form input, .search input { flex: 1; min-width: 0; font-size: 14px; }
.yt-form button { width: auto !important; flex: 0 0 auto; background: var(--accent) !important; color: #fff; justify-content: center !important; }
.yt-error { color: var(--danger); font-size: 13px; margin: 0 10px 6px; }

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
  .plan-header-inner { flex-direction: column; gap: 10px; }
  .actions { justify-content: flex-start; }
}
@media (max-width: 600px) {
  .plan-header-inner { padding: 12px 14px; }
  .actions { gap: 7px; }
  .actions :deep(.menu-panel) { left: 0; right: auto; }
}
</style>
