<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { BreakdownAction } from '../lib/breakdown/breakdownActions'
import type { Breakdown } from '../lib/breakdown/types'
import { createBreakdown, duplicateBreakdown } from '../composables/localBreakdowns'
import { routeKey } from '../composables/localUrls'
import { state } from '../composables/localState'
import { downloadBreakdown } from '../lib/breakdown/downloads'
import { tell } from '../composables/messages'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCloud, faRotateRight, faTrashCan } from '@fortawesome/free-solid-svg-icons'
import AccountMenu from '../components/AccountMenu.vue'
import BackupMenu from '../components/BackupMenu.vue'
import DriveLibrary from '../components/DriveLibrary.vue'
import CreateButton from '../components/CreateButton.vue'
import LocalLibrary from '../components/LocalLibrary.vue'
import { useSaveToDrive } from '../composables/saveToDrive'
import { driveSession } from '../composables/driveSession'
import { openFolder } from '../composables/openFolder'
import { objectKey } from '../lib/objectKey'

const { workspace, lapsed, connecting, connect, cancel } = driveSession

onMounted(driveSession.prepare)

const router = useRouter()
const search = ref('')
/** Drive tiles on screen before searching. The same box searches those. */
const driveTiles = ref(0)
/** The connected library or, after its connection ended, the same one as last seen. */
const library = computed(() => workspace.value ?? lapsed.value?.view)
const showRecent = ref(false)
const driveLibrary = useTemplateRef('driveLibrary')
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
    case 'export': return downloadBreakdown(breakdown)
    case 'save': return save(breakdown)
  }
}
</script>

<template>
  <div class="page">
    <div class="toolbar">
      <h1>Breakdowns</h1>
      <div class="actions">
        <BackupMenu />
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
          <AccountMenu />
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
