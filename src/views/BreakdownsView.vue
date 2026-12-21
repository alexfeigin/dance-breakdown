<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Breakdown } from '../lib/types'
import { applyImport, createBreakdown, deleteBreakdown, duplicateBreakdown, routeKey, state, wipeAllData } from '../composables/store'
import { exportBackup, exportBreakdown, parseImport } from '../lib/transfer'
import { downloadText } from '../lib/browser'
import { fileSlug } from '../lib/markdown'
import { flash } from '../composables/flash'
import DropMenu from '../components/DropMenu.vue'
import { ask, confirmDelete } from '../composables/confirmation'
import { releaseLocalVideo } from '../composables/localVideos'
import { driveSession } from '../composables/drive'

const { workspace, connecting, error, info, connect, cancel, disconnect } = driveSession

onMounted(driveSession.prepare)

const router = useRouter()
const search = ref('')
const breakdowns = computed(() => {
  const q = search.value.trim().toLowerCase()
  return [...state.breakdowns]
    .filter(
      p =>
        !q ||
        p.title.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.song.toLowerCase().includes(q) ||
        p.patterns.some(x => x.title.toLowerCase().includes(q)),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
})

function newBreakdown() {
  const breakdown = createBreakdown()
  router.push({ name: 'breakdown', params: { id: breakdown.id }, query: { new: '1' } })
}
function duplicate(breakdown: Breakdown) {
  duplicateBreakdown(breakdown)
  flash('Breakdown duplicated')
}
async function remove(breakdown: Breakdown) {
  if (!await confirmDelete(breakdown.title)) return
  releaseLocalVideo(breakdown.id)
  deleteBreakdown(breakdown)
  flash('Breakdown deleted')
}
function exportOne(breakdown: Breakdown) {
  downloadText(fileSlug(breakdown.title) + '.json', JSON.stringify(exportBreakdown(breakdown), null, 2), 'application/json')
}
function exportAll() {
  const stamp = new Date().toISOString().slice(0, 10)
  downloadText(`dance-breakdown-backup-${stamp}.json`, JSON.stringify(exportBackup(state.breakdowns, state.library), null, 2), 'application/json')
}
async function resetEverything() {
  const ok = await ask({
    title: 'Reset local data?',
    message: 'This deletes all local breakdowns, the Move Library and settings in this browser. Google Drive files stay in Drive. Export a backup first. This can’t be undone.',
    action: 'Reset local data', destructive: true,
  })
  if (!ok) return
  try {
    await wipeAllData()
    disconnect()
    location.reload()
  } catch {
    alert('Could not reset local data. Export a backup and check browser storage before retrying.')
  }
}
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const result = applyImport(parseImport(JSON.parse(await file.text())))
    const parts = [`${result.breakdowns} ${result.breakdowns === 1 ? 'breakdown' : 'breakdowns'}`]
    if (result.library) parts.push(`${result.library} library ${result.library === 1 ? 'pattern' : 'patterns'}`)
    flash('Imported ' + parts.join(' and '), 3500)
  } catch (error) {
    alert(error instanceof SyntaxError ? 'That file isn’t valid JSON.' : (error as Error).message)
  }
}

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
function relative(ts: number): string {
  const minutes = Math.round((Date.now() - ts) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return dateFormat.format(ts)
}
</script>

<template>
  <div class="page">
    <div class="toolbar">
      <div>
        <h1>Breakdowns</h1>
        <p class="muted sub">Review a recording and add notes for each Segment and role.</p>
      </div>
      <div class="actions">
        <input v-if="state.breakdowns.length > 3" v-model="search" type="search" placeholder="Search local breakdowns…" aria-label="Search local breakdowns" />
        <DropMenu label="Backup" align="right">
          <label class="btn file-option">
            Import a breakdown or backup (.json)…
            <input class="visually-hidden" type="file" accept="application/json,.json" @change="importFile" />
          </label>
          <button type="button" :disabled="!state.breakdowns.length" @click="exportAll">Export everything (.json)</button>
          <p class="hint">Backups include local breakdowns and the Move Library. Drive files stay in Drive.</p>
          <div class="menu-divider" />
          <button type="button" class="danger" @click="resetEverything">
            Reset local data
          </button>
        </DropMenu>
        <button v-if="!workspace || connecting" type="button" :disabled="connecting" @click="connect">
          {{ connecting ? 'Connecting…' : 'Open from Google Drive' }}
        </button>
        <button type="button" class="primary" @click="newBreakdown">Create locally</button>
      </div>
    </div>

    <p v-if="error" role="alert">{{ error }} You can still work locally.</p>
    <p v-else-if="info" role="status">{{ info }}</p>
    <button v-if="connecting" class="small" @click="cancel">Cancel connection</button>
    <section v-if="workspace && !connecting" class="panel drive">
      <div class="actions">
        <h2>Google Drive</h2>
        <span>{{ workspace.account.emailAddress || workspace.account.displayName }}</span>
        <button class="small" @click="connect">Switch account</button>
        <button class="small" @click="disconnect">Disconnect</button>
      </div>
      <p>{{ workspace.root.name }} / {{ workspace.breakdowns.name }} · {{ workspace.root.name }} / {{ workspace.videos.name }}</p>
      <ul v-if="workspace.files.length">
        <li v-for="file in workspace.files" :key="file.id">
          <RouterLink v-if="file.name.endsWith('.breakdown') || file.mimeType === 'application/json'" :to="{ name: 'drive', params: { fileId: file.id } }">{{ file.name }}</RouterLink>
          <template v-else>{{ file.name }}</template>
        </li>
      </ul>
      <p v-else class="muted">No files in your Drive folder “{{ workspace.breakdowns.name }}” yet.</p>
    </section>
    <h2>On this browser</h2>
    <div v-if="!state.breakdowns.length" class="empty-state">
      No local breakdowns yet. Create one or import a JSON file from Backup.
    </div>
    <div v-else-if="!breakdowns.length" class="empty-state">No breakdowns match “{{ search }}”.</div>

    <ul class="grid">
      <li v-for="breakdown in breakdowns" :key="breakdown.id" class="breakdown-card panel">
        <RouterLink :to="{ name: 'breakdown', params: { id: routeKey(breakdown) } }" class="card-link">
          <h2>{{ breakdown.title || 'Untitled breakdown' }}</h2>
          <p v-if="breakdown.song || breakdown.bpm" class="song" :title="breakdown.song">
            <span class="song-name">♪ {{ breakdown.song || 'Tempo' }}</span><span v-if="breakdown.bpm" class="bpm">· {{ breakdown.bpm }} BPM</span>
          </p>
          <p v-if="breakdown.description" class="desc">{{ breakdown.description }}</p>
          <ol class="preview">
            <li v-for="p in breakdown.patterns.slice(0, 4)" :key="p.id">{{ p.title || 'Untitled pattern' }}</li>
            <li v-if="breakdown.patterns.length > 4" class="more">+ {{ breakdown.patterns.length - 4 }} more</li>
          </ol>
        </RouterLink>
        <div class="meta">
          <span>
            {{ breakdown.patterns.length }} {{ breakdown.patterns.length === 1 ? 'pattern' : 'patterns' }}
            <template v-if="breakdown.video"> · {{ breakdown.video.kind === 'youtube' ? '▶ YouTube' : '▶ Local video' }}</template>
            · {{ relative(breakdown.updatedAt) }}
          </span>
          <DropMenu compact title="Breakdown actions" align="right">
            <template #label>⋯</template>
            <button type="button" @click="router.push({ name: 'breakdown', params: { id: routeKey(breakdown) } })">Open</button>
            <button type="button" @click="router.push({ name: 'view', params: { id: routeKey(breakdown) } })">View mode</button>
            <button type="button" @click="router.push({ name: 'print', params: { id: routeKey(breakdown) } })">Printable handout</button>
            <button type="button" @click="duplicate(breakdown)">Duplicate</button>
            <button type="button" @click="exportOne(breakdown)">Export (.json)</button>
            <div class="menu-divider" />
            <button type="button" class="danger" @click="remove(breakdown)">Delete</button>
          </DropMenu>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.drive { padding: 16px 20px; margin: 18px 0; overflow-wrap: anywhere; }
.drive p:last-child { margin-bottom: 0; }
h2 { font-size: 18px; }
.drive h2 { margin: 0; }
[role="alert"] { color: var(--danger); }
.toolbar { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: clamp(22px, 3vw, 30px); letter-spacing: -0.03em; }
.sub { margin: 2px 0 0; font-size: 14px; }
.actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.file-option { width: 100%; justify-content: flex-start; border: 0; font-weight: 500; padding: 8px 10px; }
.file-option:hover { background: var(--hover); }
.hint { font-size: 12px; color: var(--muted); margin: 6px 10px 4px; max-width: 250px; white-space: normal; }
.grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 16px; }
.breakdown-card { display: flex; flex-direction: column; transition: border-color 0.12s, box-shadow 0.12s; }
.breakdown-card:hover { border-color: var(--focus); box-shadow: 0 6px 18px rgba(25, 45, 36, 0.07); }
.card-link { display: block; padding: 18px 18px 8px; color: inherit; text-decoration: none; flex: 1; }
.card-link:focus-visible { outline: 3px solid var(--focus); outline-offset: -3px; border-radius: var(--radius); }
h2 { font-size: 18px; margin: 0 0 4px; }
.song { margin: 0 0 6px; font-size: 14px; font-weight: 600; color: var(--accent); display: flex; gap: 5px; white-space: nowrap; }
.song-name { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.song .bpm { color: var(--muted); font-weight: 500; flex: 0 0 auto; }
.desc { margin: 0 0 8px; color: var(--muted); font-size: 14px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.preview { margin: 8px 0 0; padding-left: 22px; font-size: 14px; color: var(--ink); }
.preview .more { list-style: none; margin-left: -22px; color: var(--muted); }
.meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px 12px 18px; font-size: 13px; color: var(--muted); border-top: 1px solid var(--line); margin-top: 8px; }
.empty-state { margin-bottom: 16px; }
</style>
