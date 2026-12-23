<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Breakdown } from '../lib/types'
import { applyImport, createBreakdown, deleteBreakdown, duplicateBreakdown, routeKey, state, wipeAllData } from '../composables/store'
import { exportBackup, exportBreakdown, parseImport } from '../lib/transfer'
import { downloadText } from '../lib/browser'
import { fileSlug } from '../lib/markdown'
import { clearVideoCache } from '../lib/videoCache'
import { flash } from '../composables/flash'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCloud, faLaptop, faPlus, faChevronDown, faClockRotateLeft, faRightFromBracket, faUserGroup } from '@fortawesome/free-solid-svg-icons'
import DriveLibrary from '../components/DriveLibrary.vue'
import DriveRecent from '../components/DriveRecent.vue'
import BreakdownCard from '../components/BreakdownCard.vue'
import DropMenu from '../components/DropMenu.vue'
import { ask, confirmDelete } from '../composables/confirmation'
import { releaseLocalVideo, releaseLocalVideos } from '../composables/localVideos'
import { driveSession } from '../composables/drive'

const { workspace, lapsed, connecting, error, info, connect, cancel, disconnect } = driveSession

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
    // Local copies can hold cached Drive bytes. Free them so Disconnect clears those too.
    await releaseLocalVideos()
    await disconnect()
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

async function clearVideos() {
  flash(await clearVideoCache() ? 'Video cache cleared' : 'Some videos are in use or storage is unavailable. Close other tabs and retry.')
}
</script>

<template>
  <div class="page">
    <div class="toolbar">
      <div>
        <h1>Breakdowns</h1>
        <p class="muted sub">Choose a Breakdown or create one to get started.</p>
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
        <button type="button" class="primary" @click="newBreakdown"><FontAwesomeIcon :icon="faPlus" /> Create locally</button>
      </div>
    </div>

    <p v-if="error" role="alert">{{ error }} You can still work locally.</p>
    <p v-else-if="info" role="status">{{ info }}</p>
    <button v-if="connecting" class="small" @click="cancel">Cancel connection</button>
    <section v-if="workspace && !connecting" class="drive">
      <div class="actions">
        <h2><FontAwesomeIcon :icon="faCloud" /> Google Drive</h2>
        <DropMenu title="Drive account" class="account">
          <template #label>
            <span>{{ workspace.account.emailAddress || workspace.account.displayName || 'Account' }}</span>
            <FontAwesomeIcon :icon="faChevronDown" />
          </template>
          <div class="menu-label">Connected to Google Drive</div>
          <button @click="connect"><FontAwesomeIcon :icon="faUserGroup" /> Switch account</button>
          <button @click="clearVideos">Clear video cache</button>
          <button @click="disconnect"><FontAwesomeIcon :icon="faRightFromBracket" /> Disconnect</button>
        </DropMenu>
      </div>
      <DriveLibrary :key="workspace.account.permissionId + workspace.breakdowns.id + workspace.videos.id" :workspace="workspace" />
    </section>
    <section v-if="!workspace && lapsed?.recent.length" class="drive">
      <div class="actions">
        <h2><FontAwesomeIcon :icon="faCloud" /> Google Drive</h2>
        <div class="actions lapsed">
          <span class="muted">{{ lapsed.email }}</span>
          <button :disabled="connecting" @click="connect">Reconnect</button>
          <button :disabled="connecting" @click="disconnect"><FontAwesomeIcon :icon="faRightFromBracket" /> Disconnect</button>
        </div>
      </div>
      <h3><FontAwesomeIcon :icon="faClockRotateLeft" /> Recent</h3>
      <DriveRecent :files="lapsed.recent" />
    </section>
    <h2><FontAwesomeIcon :icon="faLaptop" /> On this browser</h2>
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

h2 { font-size: 18px; }
h2 svg { color: var(--accent); margin-right: 4px; font-size: .9em; }
.drive h2 { margin: 0; }
.drive .actions { justify-content: space-between; }
h3 { margin: 14px 0 4px; font-size: 15px; }
h3 svg { color: var(--accent); margin-right: 4px; }
.lapsed { min-width: 0; font-size: 14px; }
.account { min-width: 0; max-width: 57%; }
.account :deep(summary) { background: transparent; border-color: transparent; color: var(--accent); padding-inline: 5px; }
.account span { overflow: hidden; text-overflow: ellipsis; }
.account :deep(.menu-label) { text-transform: none; letter-spacing: 0; font-size: 13px; }
[role="alert"] { color: var(--danger); }
.toolbar { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: clamp(22px, 3vw, 30px); letter-spacing: -0.03em; }
.sub { margin: 2px 0 0; font-size: 14px; }
.actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.file-option { width: 100%; justify-content: flex-start; border: 0; font-weight: 500; padding: 8px 10px; }
.file-option:hover { background: var(--hover); }
.hint { font-size: 12px; color: var(--muted); margin: 6px 10px 4px; max-width: 250px; white-space: normal; }
.grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 16px; }
.empty-state { margin-bottom: 16px; }
</style>
