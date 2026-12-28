<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { BreakdownAction } from '../lib/breakdown/breakdownActions'
import type { Breakdown } from '../lib/breakdown/types'
import { applyImport, createBreakdown, duplicateBreakdown, forBackup, routeKey, state, wipeAllData } from '../composables/store'
import { exportBackup, exportBreakdown, parseImport } from '../lib/breakdown/transfer'
import { downloadText } from '../lib/browser'
import { fileSlug } from '../lib/breakdown/markdown'
import { clearVideoCache } from '../lib/video/videoCache'
import { tell } from '../composables/messages'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCloud, faChevronDown, faRightFromBracket, faUserGroup, faRotateRight, faBroom, faDownload, faTrashCan, faUpload } from '@fortawesome/free-solid-svg-icons'
import DriveLibrary from '../components/DriveLibrary.vue'
import CreateButton from '../components/CreateButton.vue'
import LocalLibrary from '../components/LocalLibrary.vue'
import DropMenu from '../components/DropMenu.vue'
import { ask } from '../composables/confirmation'
import { useSaveToDrive } from '../composables/saveToDrive'
import { releaseLocalVideos } from '../composables/localVideos'
import { driveSession } from '../composables/drive'
import { openFolder, showFolder } from '../composables/localFolder'
import { objectKey } from '../lib/objectKey'
import { explain } from '../lib/userFacingError'
import { count } from '../lib/wording'

const { workspace, lapsed, connecting, connect, switchAccount, cancel, disconnect } = driveSession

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

/* Pressing a Drive tile opens the editor. The tile's own address is the one to share, so a copied link or a new tab
   opens View mode and takes no editing from another tab. Without a connection the press reconnects first:
   Google's window opens from this click. */
const opening = ref<string>()
let latest: ReturnType<typeof connect> | undefined
let here = true
onBeforeUnmount(() => { here = false })
async function openTile(event: MouseEvent) {
  const link = (event.target as Element).closest('a')
  // A new tab or window opens the Breakdown's own page, which has its own Reconnect.
  if (!link?.hash.startsWith('#/drive/') || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
  const address = link.hash.slice(1)
  const { path, query } = router.resolve(address)
  const open = () => router.push({ path: path + '/edit', query })
  if (workspace.value) {
    event.preventDefault()
    return open()
  }
  if (!lapsed.value) return
  event.preventDefault()
  const { account } = lapsed.value
  opening.value = address
  const attempt = latest = connect()
  const opened = await attempt
  // Another tile was chosen meanwhile, or the user left this page.
  if (latest !== attempt || !here) return
  opening.value = undefined
  // The tile belongs to the account it was shown for. Another account gets its own library.
  if (opened?.account.permissionId === account) return open()
}

function newBreakdown() {
  const breakdown = createBreakdown({ folder: openFolder.value })
  router.push({ name: 'breakdown', params: { id: breakdown.id }, query: { new: '1' } })
}
function duplicate(breakdown: Breakdown) {
  duplicateBreakdown(breakdown)
  tell('Breakdown duplicated')
}
function exportOne(breakdown: Breakdown) {
  downloadText(fileSlug(breakdown.title) + '.json', JSON.stringify(exportBreakdown(breakdown), null, 2), 'application/json')
}

const { save, saving } = useSaveToDrive()
const beingSaved = 'It is being saved to Google Drive.'
function unavailable(breakdown: Breakdown) {
  if (!saving.value) return
  return breakdown.id === saving.value
    ? { save: beingSaved, move: beingSaved, delete: beingSaved }
    : { save: 'Another save is running.' }
}

function act(action: BreakdownAction, breakdown: Breakdown) {
  const visit = (screen?: 'view' | 'print') => router.push({ name: 'breakdown', params: { id: routeKey(breakdown), screen } })
  switch (action) {
    case 'open': return visit()
    case 'view': return visit('view')
    case 'print': return visit('print')
    case 'duplicate': return duplicate(breakdown)
    case 'export': return exportOne(breakdown)
    case 'save': return save(breakdown)
  }
}
function exportAll() {
  const stamp = new Date().toISOString().slice(0, 10)
  downloadText(`dance-breakdown-backup-${stamp}.json`, JSON.stringify(exportBackup(forBackup(), state.library, state.folders), null, 2), 'application/json')
}
async function resetEverything() {
  const ok = await ask({
    title: 'Reset local data?',
    message: 'This deletes all Local Breakdowns, their folders, the Trash, the Move Library and settings in this browser. Google Drive files stay in Drive. Export a backup first. This can’t be undone.',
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
    tell('Local data was not reset. Export a backup and check browser storage before retrying.', { tone: 'error' })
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
    const parts = [`${count(result.breakdowns, 'Breakdown')}`]
    if (result.library) parts.push(`${count(result.library, 'move')} for the Move Library`)
    tell('Imported ' + parts.join(' and '))
  } catch (error) {
    tell('Nothing was imported from “' + file.name + '”. ' + (error instanceof SyntaxError ? 'That file isn’t valid JSON.' : explain(error) ?? 'The file couldn’t be read.'), { tone: 'error' })
  }
}

async function clearVideos() {
  if (await clearVideoCache()) tell('Video cache cleared')
  else tell('The Video cache was not cleared. Some Videos are in use or storage is unavailable. Close other tabs and retry.', { tone: 'error' })
}
</script>

<template>
  <div class="page">
    <div class="toolbar">
      <h1>Breakdowns</h1>
      <div class="actions">
        <DropMenu label="Backup" align="right">
          <label class="btn">
            <FontAwesomeIcon :icon="faUpload" fixed-width /> Import a Breakdown or backup (.json)…
            <input class="visually-hidden" type="file" accept="application/json,.json" @change="importFile" />
          </label>
          <button type="button" :disabled="!state.breakdowns.length && !state.folders.length" @click="exportAll"><FontAwesomeIcon :icon="faDownload" fixed-width /> Export everything (.json)</button>
          <p class="menu-note">Backups include Local Breakdowns, their folders and the Move Library. Drive files stay in Drive.</p>
          <div class="menu-divider" />
          <button type="button" class="danger" @click="resetEverything">
            <FontAwesomeIcon :icon="faTrashCan" fixed-width /> Reset local data
          </button>
        </DropMenu>
        <RouterLink class="btn" to="/trash"><FontAwesomeIcon :icon="faTrashCan" /> Trash</RouterLink>
        <button v-if="!workspace && !lapsed" type="button" :disabled="connecting" @click="connect">
          <FontAwesomeIcon :icon="faCloud" /> {{ connecting ? 'Connecting…' : 'Google Drive' }}
        </button>
        <button v-if="connecting && !workspace && !lapsed" type="button" class="quiet" aria-label="Cancel connection" @click="cancel">Cancel</button>
      </div>
      <input v-if="search || state.breakdowns.length + driveTiles > 3" v-model="search" type="search" placeholder="Search Breakdowns…" aria-label="Search Breakdowns" />
    </div>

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
            <button @click="switchAccount"><FontAwesomeIcon :icon="faUserGroup" fixed-width /> Switch account</button>
            <button @click="clearVideos"><FontAwesomeIcon :icon="faBroom" fixed-width /> Clear Video cache</button>
            <button @click="disconnect"><FontAwesomeIcon :icon="faRightFromBracket" fixed-width /> Disconnect</button>
          </DropMenu>
          <button v-if="connecting || !workspace" type="button" :aria-label="connecting ? 'Cancel connection' : undefined" @click="toggleConnection">
            <template v-if="connecting"><FontAwesomeIcon :icon="faRotateRight" spin /> Cancel</template>
            <template v-else>Reconnect</template>
          </button>
          <span v-if="connecting" class="visually-hidden" role="status">Connecting…</span>
        </div>
      </div>
      <DriveLibrary v-if="library" ref="driveLibrary" :key="objectKey(library)" v-model:show-recent="showRecent" :workspace="library" :lapsed="!workspace"
        :opening="opening" :search="search" :saving="!!saving" @tiles="driveTiles = $event" />
    </section>
    <LocalLibrary :search="search" :unavailable="unavailable" @create="newBreakdown" @choose="act" />
  </div>
</template>

<style scoped>
.toolbar > h1 { margin-right: auto; }
.drive { margin: 18px 0 28px; overflow-wrap: anywhere; }

h2 { font-size: 18px; }
h2 svg { color: var(--accent); margin-right: 4px; font-size: .9em; }
.drive h2 { margin: 0; }
.drive > .actions { flex-wrap: nowrap; }
.drive h2 { flex: none; }
.connection { margin-left: auto; display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; }
.connection > button { flex: none; }
.account { min-width: 0; flex-shrink: 1; }
.account :deep(summary) { background: transparent; border-color: transparent; color: var(--accent); padding-inline: 5px; }
.account span { overflow: hidden; text-overflow: ellipsis; }
.account :deep(.menu-label) { text-transform: none; letter-spacing: 0; font-size: 13px; }
@media (max-width: 600px) {
  /* The buttons stay beside the title, and the search takes its own line. */
  .toolbar { gap: 12px; }
  .toolbar input[type='search'] { flex: 1 1 100%; }
}
@media (max-width: 500px) {
  /* Reconnect and Cancel need this place. */
  .yields { display: none; }
}
</style>
