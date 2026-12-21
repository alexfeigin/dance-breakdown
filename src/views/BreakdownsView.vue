<script setup lang="ts">
import { computed, onMounted, ref, shallowReactive, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { Breakdown } from '../lib/types'
import { applyImport, createBreakdown, deleteBreakdown, duplicateBreakdown, routeKey, state, wipeAllData } from '../composables/store'
import { exportBackup, exportBreakdown, parseImport } from '../lib/transfer'
import { downloadText } from '../lib/browser'
import { fileSlug } from '../lib/markdown'
import { flash } from '../composables/flash'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFolder, faFile } from '@fortawesome/free-solid-svg-icons'
import { folderType, type DriveFile } from '../lib/drive'
import { openDocument } from '../lib/driveDocuments'
import BreakdownCard from '../components/BreakdownCard.vue'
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

const previews = shallowReactive(new Map<string, Breakdown | null>())
function isDocument(file: DriveFile) {
  return file.mimeType !== folderType && (file.name.endsWith('.breakdown') || file.mimeType === 'application/json')
}

// Keep list order stable. A slow or damaged document only delays its own card.
watch([workspace, connecting], ([target, switching], _, onCleanup) => {
  previews.clear()
  if (!target || switching) return
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  const signal = AbortSignal.any([target.signal, controller.signal])
  const { drive } = target
  const queue = target.files.filter(isDocument).values()
  async function loadNext() {
    for (const file of queue) {
      if (signal.aborted) return
      try {
        const { plan } = await openDocument(drive, file, signal)
        if (!signal.aborted) previews.set(file.id, plan)
      } catch {
        if (!signal.aborted) previews.set(file.id, null)
      }
    }
  }
  for (let worker = 0; worker < 4; worker++) void loadNext()
}, { immediate: true })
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
    <section v-if="workspace && !connecting" class="drive">
      <div class="actions">
        <h2>Google Drive</h2>
        <span>{{ workspace.account.emailAddress || workspace.account.displayName }}</span>
        <button class="small" @click="connect">Switch account</button>
        <button class="small" @click="disconnect">Disconnect</button>
      </div>
      <p class="muted">{{ workspace.root.name }} / {{ workspace.breakdowns.name }} · {{ workspace.root.name }} / {{ workspace.videos.name }}</p>
      <ul v-if="workspace.files.length" class="grid">
        <template v-for="file in workspace.files" :key="file.id">
          <BreakdownCard
            v-if="isDocument(file)"
            :to="{ name: 'drive', params: { fileId: file.id } }"
            :file-name="file.name"
            :breakdown="previews.get(file.id)"
          />
          <li v-else class="panel file">
            <FontAwesomeIcon :icon="file.mimeType === folderType ? faFolder : faFile" />
            <span>{{ file.name }}</span>
          </li>
        </template>
      </ul>
      <p v-else class="muted">No files in your Drive folder “{{ workspace.breakdowns.name }}” yet.</p>
    </section>
    <h2>On this browser</h2>
    <div v-if="!state.breakdowns.length" class="empty-state">
      No local breakdowns yet. Create one or import a JSON file from Backup.
    </div>
    <div v-else-if="!breakdowns.length" class="empty-state">No breakdowns match “{{ search }}”.</div>

    <ul class="grid">
      <BreakdownCard v-for="breakdown in breakdowns" :key="breakdown.id" :breakdown="breakdown"
        :to="{ name: 'breakdown', params: { id: routeKey(breakdown) } }">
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
      </BreakdownCard>
    </ul>
  </div>
</template>

<style scoped>
.drive { margin: 18px 0 28px; overflow-wrap: anywhere; }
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
.grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 16px; }
.file { padding: 18px; display: flex; gap: 10px; align-items: center; align-self: start; font-weight: 600; }
.file svg { color: var(--accent); }
.empty-state { margin-bottom: 16px; }
</style>
