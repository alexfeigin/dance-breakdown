<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { BreakdownAction } from '../lib/breakdownActions'
import type { Breakdown } from '../lib/types'
import { applyImport, createBreakdown, deleteBreakdown, duplicateBreakdown, routeKey, state, wipeAllData } from '../composables/store'
import { exportBackup, exportBreakdown, parseImport } from '../lib/transfer'
import { downloadText } from '../lib/browser'
import { fileSlug } from '../lib/markdown'
import { clearVideoCache } from '../lib/videoCache'
import { flash } from '../composables/flash'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCloud, faChevronDown, faRightFromBracket, faUserGroup, faRotateRight, faXmark } from '@fortawesome/free-solid-svg-icons'
import DriveLibrary from '../components/DriveLibrary.vue'
import CreateButton from '../components/CreateButton.vue'
import LocalLibrary from '../components/LocalLibrary.vue'
import DropMenu from '../components/DropMenu.vue'
import SaveToDrive from '../components/SaveToDrive.vue'
import { ask, confirmDelete } from '../composables/confirmation'
import { releaseLocalVideo, releaseLocalVideos } from '../composables/localVideos'
import { driveSession } from '../composables/drive'
import { openFolder, showFolder } from '../composables/localFolder'
import { objectKey } from '../lib/objectKey'

const { workspace, lapsed, connecting, error, info, connect, switchAccount, cancel, disconnect } = driveSession

onMounted(driveSession.prepare)

const router = useRouter()
const search = ref('')
/** Drive tiles on screen before searching. The same box searches those. */
const driveTiles = ref(0)
/** The connected library or, after its connection ended, the same one as last seen. */
const library = computed(() => workspace.value ?? lapsed.value?.view)
const email = computed(() => workspace.value
  ? workspace.value.account.emailAddress || workspace.value.account.displayName : lapsed.value?.email)
const showRecent = ref(false)
const driveLibrary = ref<InstanceType<typeof DriveLibrary>>()
watch(library, (next, previous) => {
  driveTiles.value = 0
  if (next?.account.permissionId !== previous?.account.permissionId) showRecent.value = false
})

/** One button for both, so it keeps the focus. The second half of a double-click must not cancel what the first began. */
function toggleConnection(event: MouseEvent) {
  if (!connecting.value) void connect()
  else if (event.detail < 2) cancel()
}

/* A Drive tile without a connection: reconnect, then open it. Google's window opens from this click. */
const opening = ref<string>()
let latest: ReturnType<typeof connect> | undefined
let here = true
onBeforeUnmount(() => { here = false })
async function openTile(event: MouseEvent) {
  const link = (event.target as Element).closest('a')
  // A new tab or window opens the Breakdown's own page, which has its own Reconnect.
  if (!link || workspace.value || !lapsed.value || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  event.preventDefault()
  const { account } = lapsed.value
  const address = opening.value = link.hash.slice(1)
  const attempt = latest = connect()
  const opened = await attempt
  // Another tile was chosen meanwhile, or the user left this page.
  if (latest !== attempt || !here) return
  opening.value = undefined
  // The tile belongs to the account it was shown for. Another account gets its own library.
  if (opened?.account.permissionId === account) return router.push(address)
}

function newBreakdown() {
  const breakdown = createBreakdown({ folder: openFolder.value })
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

/* Save to Google Drive from a tile. The component keeps the attempt after the menu closes. */
const saver = ref<InstanceType<typeof SaveToDrive>>()
const saveRow = ref<HTMLElement>()
const saving = shallowRef<Breakdown>()
const beingSaved = 'It is being saved to Google Drive.'
function unavailable(breakdown: Breakdown) {
  if (!saver.value?.busy) return
  return breakdown === saving.value
    ? { save: beingSaved, move: beingSaved, delete: beingSaved }
    : { save: 'Another save is running.' }
}
function saveToDrive(breakdown: Breakdown) {
  saving.value = breakdown
  void saver.value?.save(breakdown)
}
watch(() => saver.value?.active, async active => {
  if (!active) return
  await nextTick()
  saveRow.value?.scrollIntoView({ block: 'nearest' })
})

function act(action: BreakdownAction, breakdown: Breakdown) {
  const params = { id: routeKey(breakdown) }
  switch (action) {
    case 'open': return router.push({ name: 'breakdown', params })
    case 'view': return router.push({ name: 'view', params })
    case 'print': return router.push({ name: 'print', params })
    case 'duplicate': return duplicate(breakdown)
    case 'export': return exportOne(breakdown)
    case 'save': return saveToDrive(breakdown)
    case 'delete': return remove(breakdown)
  }
}
function exportAll() {
  const stamp = new Date().toISOString().slice(0, 10)
  downloadText(`dance-breakdown-backup-${stamp}.json`, JSON.stringify(exportBackup(state.breakdowns, state.library, state.folders), null, 2), 'application/json')
}
async function resetEverything() {
  const ok = await ask({
    title: 'Reset local data?',
    message: 'This deletes all local breakdowns, their folders, the Move Library and settings in this browser. Google Drive files stay in Drive. Export a backup first. This can’t be undone.',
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
    // What was imported may be in any folder.
    showFolder([])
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
        <input v-if="search || state.breakdowns.length + driveTiles > 3" v-model="search" type="search" placeholder="Search Breakdowns…" aria-label="Search Breakdowns" />
        <DropMenu label="Backup" align="right">
          <label class="btn file-option">
            Import a breakdown or backup (.json)…
            <input class="visually-hidden" type="file" accept="application/json,.json" @change="importFile" />
          </label>
          <button type="button" :disabled="!state.breakdowns.length && !state.folders.length" @click="exportAll">Export everything (.json)</button>
          <p class="hint">Backups include local breakdowns, their folders and the Move Library. Drive files stay in Drive.</p>
          <div class="menu-divider" />
          <button type="button" class="danger" @click="resetEverything">
            Reset local data
          </button>
        </DropMenu>
        <button v-if="!workspace && !lapsed" type="button" :disabled="connecting" @click="connect">
          <FontAwesomeIcon :icon="faCloud" /> {{ connecting ? 'Connecting…' : 'Google Drive' }}
        </button>
      </div>
    </div>

    <!-- Beside tiles it floats, so that nothing on screen moves and it shows wherever the user clicked. -->
    <div v-if="error || info" class="notice" :class="{ floating: workspace || lapsed }">
      <p v-if="error" role="alert">{{ error }} You can still work locally.</p>
      <p v-else role="status">{{ info }}</p>
      <button v-if="workspace || lapsed" class="ghost" aria-label="Dismiss" @click="cancel"><FontAwesomeIcon :icon="faXmark" /></button>
    </div>
    <button v-if="connecting && !workspace && !lapsed" class="small" @click="cancel">Cancel connection</button>
    <section v-if="workspace || lapsed" class="drive" @click.capture="openTile">
      <div class="actions">
        <h2><FontAwesomeIcon :icon="faCloud" /> Google Drive</h2>
        <CreateButton v-if="driveLibrary?.canStart" place="in Google Drive" :class="{ yields: connecting || !workspace }"
          :disabled="driveLibrary.locked" :busy="driveLibrary.starting" @click="driveLibrary.start()" />
        <div class="connection">
          <DropMenu title="Drive account" class="account">
            <template #label>
              <span>{{ email || 'Account' }}</span>
              <FontAwesomeIcon :icon="faChevronDown" />
            </template>
            <div class="menu-label">{{ workspace ? 'Connected to Google Drive' : 'Not connected' }}</div>
            <button @click="switchAccount"><FontAwesomeIcon :icon="faUserGroup" /> Switch account</button>
            <button @click="clearVideos">Clear video cache</button>
            <button @click="disconnect"><FontAwesomeIcon :icon="faRightFromBracket" /> Disconnect</button>
          </DropMenu>
          <button v-if="connecting || !workspace" type="button" :aria-label="connecting ? 'Cancel connection' : undefined" @click="toggleConnection">
            <template v-if="connecting"><FontAwesomeIcon :icon="faRotateRight" spin /> Cancel</template>
            <template v-else>Reconnect</template>
          </button>
          <span v-if="connecting" class="visually-hidden" role="status">Connecting…</span>
        </div>
      </div>
      <DriveLibrary v-if="library" ref="driveLibrary" :key="objectKey(library)" v-model:show-recent="showRecent" :workspace="library" :lapsed="!workspace"
        :opening="opening" :search="search" @tiles="driveTiles = $event" />
    </section>
    <LocalLibrary :search="search" :unavailable="unavailable" @create="newBreakdown" @choose="act">
      <div v-show="saver?.active" ref="saveRow" class="save-row panel">
        <RouterLink v-if="saving" :to="{ name: 'breakdown', params: { id: routeKey(saving) } }">{{ saving.title || 'Untitled breakdown' }}</RouterLink>
        <SaveToDrive ref="saver" listed :breakdown="saving" :saved="() => flash('Saved to Google Drive', 4000)" />
      </div>
    </LocalLibrary>
  </div>
</template>

<style scoped>
.drive { margin: 18px 0 28px; overflow-wrap: anywhere; }

h2 { font-size: 18px; }
h2 svg { color: var(--accent); margin-right: 4px; font-size: .9em; }
.drive h2 { margin: 0; }
.drive > .actions { flex-wrap: nowrap; }
.drive h2 { flex: none; }
.connection { margin-left: auto; display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; }
.connection > button { flex: none; }
.account { min-width: 0; flex-shrink: 1; }
.floating {
  position: fixed; z-index: 35; left: 50%; bottom: calc(16px + env(safe-area-inset-bottom)); transform: translateX(-50%);
  display: flex; align-items: center; gap: 8px; width: max-content; max-width: calc(100vw - 28px); padding: 8px 8px 8px 16px;
  background: var(--paper); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: 0 10px 30px #25312e20; font-size: 14px;
}
.floating p { margin: 0; }
.floating button { border: 0; }
.account :deep(summary) { background: transparent; border-color: transparent; color: var(--accent); padding-inline: 5px; }
.account span { overflow: hidden; text-overflow: ellipsis; }
.account :deep(.menu-label) { text-transform: none; letter-spacing: 0; font-size: 13px; }
[role="alert"] { color: var(--danger); }
.toolbar { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
@media (max-width: 500px) {
  /* Reconnect and Cancel need this place. */
  .yields { display: none; }
}
h1 { margin: 0; font-size: clamp(22px, 3vw, 30px); letter-spacing: -0.03em; }
.sub { margin: 2px 0 0; font-size: 14px; }
.actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.file-option { width: 100%; justify-content: flex-start; border: 0; font-weight: 500; padding: 8px 10px; }
.file-option:hover { background: var(--hover); }
.hint { font-size: 12px; color: var(--muted); margin: 6px 10px 4px; max-width: 250px; white-space: normal; }
.save-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 12px 18px; margin-bottom: 16px; overflow-wrap: anywhere; }
</style>
