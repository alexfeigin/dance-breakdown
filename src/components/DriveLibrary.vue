<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faClockRotateLeft, faFileLines, faFilm, faFolderOpen, faFolderPlus, faRotateRight, faUserGroup } from '@fortawesome/free-solid-svg-icons'
import { confirmShared } from '../composables/createInDrive'
import { useDriveDrafts } from '../composables/driveDrafts'
import { useDriveFolder } from '../composables/driveFolder'
import { useDriveListRefresh } from '../composables/driveListRefresh'
import { useDriveMoving } from '../composables/driveMoving'
import { useDriveRequests } from '../composables/driveRequests'
import { hiddenActions, staysDuringSave, useDriveTileActions } from '../composables/driveTileActions'
import type { Workspace } from '../composables/driveWorkspace'
import { catchFocus } from '../composables/focus'
import { useLifetime } from '../composables/lifetime'
import { matchesSearch } from '../lib/breakdown/breakdownSearch'
import { tellApart } from '../lib/breakdown/lookalikes'
import { type DriveFile, folderType } from '../lib/drive/drive'
import { beginDocument } from '../lib/drive/driveCreate'
import { DriveError } from '../lib/drive/driveErrors'
import { addFolder, isDocument, withKey } from '../lib/drive/driveLibrary'
import { accessChange } from '../lib/drive/driveMove'
import { untilAny } from '../lib/signals'
import BreakdownCard from './BreakdownCard.vue'
import BreakdownMenu from './BreakdownMenu.vue'
import DragPreview from './DragPreview.vue'
import DriveDrafts from './DriveDrafts.vue'
import DriveRecent from './DriveRecent.vue'
import DriveShare from './DriveShare.vue'
import DriveVideoTile from './DriveVideoTile.vue'
import FolderForm from './FolderForm.vue'
import FolderTile from './FolderTile.vue'
import FolderTrail from './FolderTrail.vue'
import ItemMenu from './ItemMenu.vue'
import MoveBar from './MoveBar.vue'
import SaveCopy from './SaveCopy.vue'

/** The library of a Drive account: its Breakdowns and Videos in their folders, what is shared with it, and what it opened last. */
const props = defineProps<{
  workspace: Workspace; search?: string
  /** The connection ended. The workspace stays on screen as last seen, and nothing here asks Drive. */
  lapsed?: boolean
  /** A Local Breakdown is being saved to Drive, into any folder. */
  saving?: boolean
  /** The address of the Breakdown that opens once Drive is connected again. */
  opening?: string
}>()
/** Kept by the page, so it survives a reconnect. */
const showRecent = defineModel<boolean>('showRecent', { default: false })
const emit = defineEmits<{ tiles: [count: number] }>()
const router = useRouter()
const target = props.workspace
const { videos, breakdowns, recent, accountSignal } = target
const signal = untilAny(target.signal, useLifetime())
const root = useTemplateRef('root')
const dragPreview = useTemplateRef<InstanceType<typeof DragPreview>>('dragPreview')
/** The form for a new folder is open. */
const creating = ref(false)
/** Not `lapsed`: the template would take that for the prop. */
const isLapsed = () => !!props.lapsed
/** If the focus was on a tile that is gone, keep it in the library. */
const settled = () => catchFocus(() => root.value)

const requests = useDriveRequests(target, signal)
const { busy, run } = requests
const openFolder = useDriveFolder(target, requests, { start: [...target.path], signal, lapsed: isLapsed, opening() { creating.value = false } })
const { path, files, folder, folders, refreshing, unread, trail, visited, navigate } = openFolder
const documents = computed(() => path.value[0].id === breakdowns.id)
const locked = computed(() => busy.value || !!props.lapsed)
const menuNote = computed(() => props.lapsed ? 'Reconnect to use these.' : undefined)
const searching = computed(() => !!props.search?.trim())
const canCreate = computed(() => folder.value.capabilities?.canAddChildren)

const drafts = useDriveDrafts(target, signal)
/** Breakdowns with input that Drive never got, such as after closing the tab. They have no tile. */
const unfinished = computed(() => moving.value || showRecent.value || !documents.value ? []
  : drafts.drafts.value.filter(draft => !files.value.some(file => file.id === draft.doc.id)))
async function discardDraft(id: string) {
  const arrived = await drafts.discard(id)
  if (!arrived) return
  target.added(arrived.file, arrived.path)
  openFolder.update()
  target.documents.read(arrived.file).catch(() => {})
}

/* ---------- search: the tiles on screen. Folders stay, because what is inside them isn't searched. ---------- */
const matches = (file: DriveFile) => matchesSearch(props.search ?? '', isDocument(file) ? target.documents.preview(file.id) : undefined, file.name)

const actions = useDriveTileActions(target, requests, openFolder, { signal, matches, settled, startMove: file => startMove(file), duplicated: drafts.read })
const { sharing, copying, videoKeys, act, removeListed } = actions
const { moving, start: startMove, moveHere, dragged, point, bin, overBin, isDragged, stop: stopMoving } = useDriveMoving(target, requests, openFolder, {
  signal, root, preview: dragPreview, actions, settled,
  draggable: () => !locked.value && !searching.value,
  saving: () => !!props.saving,
  starting() { creating.value = false },
})
const moveNotice = computed(() => moving.value && accessChange(moving.value.from, path.value, !!moving.value.item.ownedByMe))

/* ---------- the lists that aren't a folder ---------- */
const { problem: recentMessage, refresh: refreshRecent } = useDriveListRefresh(target.refreshRecent, {
  key: 'recent', signal, accountSignal, lapsed: isLapsed,
  failed: 'Could not check your recent Breakdowns in Drive. This list may be out of date.',
  showing: () => showRecent.value && !!recent.value.length,
})
const { problem: sharedMessage, refresh: refreshShared, stop: stopShared } = useDriveListRefresh(target.refreshShared, {
  key: 'shared', signal, accountSignal, lapsed: isLapsed,
  failed: 'Could not check which Breakdowns are shared with you. Refresh to try again.',
  showing: () => !!sharedFiles.value.length,
})

watch(isLapsed, () => {
  // Requests end with the connection, and their failures are not news.
  openFolder.supersede()
  creating.value = false
  unread.value = sharedMessage.value = recentMessage.value = ''
  sharing.value = copying.value = undefined
  stopMoving()
})

/** Refresh always reads Drive before showing. */
function reload() {
  void run(openFolder.read)
  void refreshRecent()
  if (showShared.value) void refreshShared()
}
async function create(name: string) {
  await addFolder(target, path.value, name, signal)
  signal.throwIfAborted()
  await openFolder.read()
}

/* ---------- Create: a new Breakdown in the open folder, from the section's heading, or for a Video, from its tile. ---------- */
/** Whether a new Breakdown has a folder on screen to go in. */
const canStart = computed(() => !moving.value && !showRecent.value && documents.value && !!canCreate.value)
const starting = ref(false)
/** The Video that the new Breakdown is for. */
const startingFor = ref<string>()
function start() {
  if (canStart.value) begin(path.value)
}
/** Videos have folders of their own, so the Breakdown goes to the top of the Breakdowns folder. */
function startFor(video: DriveFile) {
  begin([breakdowns], withKey(video, target.known.get(video.id)))
}
/** Nothing is created in Drive yet. The editor does that, once there is something to save. */
function begin(place: DriveFile[], video?: DriveFile) {
  if (locked.value) return
  starting.value = true
  startingFor.value = video?.id
  void run(async () => {
    const fileId = await beginDocument({ ...target, signal }, place, confirmShared(signal), video)
    if (fileId && !signal.aborted) await editNew(fileId)
  }).finally(() => {
    starting.value = false
    startingFor.value = undefined
  })
}
const editNew = (fileId: string) => router.push({ name: 'drive', params: { fileId, screen: 'edit' }, query: { new: '1' } })
defineExpose({ start, canStart, starting, locked })

async function pick() {
  const [selection] = await target.pick(signal)
  if (!selection || signal.aborted) return
  const file = await target.drive.metadata(selection, signal)
  signal.throwIfAborted()
  if (!isDocument(file)) throw new DriveError('Select a Breakdown file in Google Picker.')
  if (!file.capabilities?.canDownload) throw new DriveError('Download denied. Ask the owner for access.')
  target.selected(file)
  await router.push({ name: 'drive', params: { fileId: file.id } })
}

void refreshRecent()
if (documents.value && path.value.length === 1) {
  openFolder.show(path.value, target.files)
  target.documents.show(files.value)
} else void navigate(path.value)
// Discovery can confirm a newer root listing after a remembered one was shown.
watch(target.listing, () => {
  if (!busy.value && !moving.value) openFolder.update()
})
const showShared = computed(() => !moving.value && !showRecent.value && documents.value && path.value.length === 1)
watch(showShared, visible => {
  if (visible) void refreshShared()
  else stopShared()
}, { immediate: true })

/* ---------- tiles ---------- */
// A Breakdown someone else keeps in this folder already has a tile above.
const sharedFiles = computed(() => target.shared.value.filter(file => !files.value.some(item => item.id === file.id))
  .sort((a, b) => a.name.localeCompare(b.name)))
const items = computed(() => files.value.filter(file => file.mimeType !== folderType))

/** Undefined while it loads. Without a connection nothing is loading. */
function preview({ id }: DriveFile) {
  const known = target.documents.preview(id)
  return known === undefined && props.lapsed ? null : known
}
/** Lines for the tiles of one grid that would otherwise look the same. A search doesn't change them. */
function differences(listed: DriveFile[]) {
  return tellApart(listed.flatMap(file => {
    const breakdown = isDocument(file) && preview(file)
    return breakdown ? [{ id: file.id, fileName: file.name, breakdown }] : []
  }))
}
const itemDetails = computed(() => differences(items.value))
const sharedDetails = computed(() => differences(sharedFiles.value))
const address = (file: DriveFile, from?: 'shared') => ({ name: 'drive', params: { fileId: file.id }, query: { ...(from && { from }) } })
const isOpening = (file: DriveFile, from?: 'shared') => !!props.opening && router.resolve(address(file, from)).fullPath === props.opening

const shownItems = computed(() => items.value.filter(matches))
const shownShared = computed(() => sharedFiles.value.filter(matches))
const shownRecent = computed(() => recent.value.filter(matches))
watch(() => showRecent.value ? recent.value.length : items.value.filter(isDocument).length + (showShared.value ? sharedFiles.value.length : 0),
  count => emit('tiles', count), { immediate: true })

function openLibrary(root: DriveFile) {
  showRecent.value = false
  void navigate([root])
}
</script>

<template>
  <div ref="root" class="library" tabindex="-1">
    <DriveShare v-if="sharing" :workspace="target" :document="sharing.file" :video="sharing.video" :video-keys="videoKeys"
      :replacement="false" @close="sharing = undefined" />
    <SaveCopy v-if="copying" :workspace="target" :document="copying" :video-keys="videoKeys" persist @close="copying = undefined" />
    <div v-if="!moving" class="tabs">
      <button :disabled="busy" :aria-pressed="documents && !showRecent" @click="openLibrary(breakdowns)">
        <FontAwesomeIcon :icon="faFileLines" /> {{ breakdowns.name }}
      </button>
      <button :disabled="busy || !visited([videos])" :aria-pressed="!documents && !showRecent" @click="openLibrary(videos)">
        <FontAwesomeIcon :icon="faFilm" /> {{ videos.name }}
      </button>
      <button v-if="recent.length || showRecent" :disabled="busy" :aria-pressed="showRecent" aria-label="Recent on Drive"
        @click="showRecent = true; creating = false; refreshRecent()">
        <FontAwesomeIcon :icon="faClockRotateLeft" /> Recent
      </button>
    </div>
    <template v-if="showRecent">
      <DriveRecent :files="shownRecent" :opening="opening" />
      <p v-if="!recent.length" class="empty-state">{{ recentMessage ? 'Your recent Breakdowns can’t be shown, because Google Drive didn’t answer. Open this tab again to retry.' : 'No recent Breakdowns available.' }}</p>
      <p v-else-if="!shownRecent.length" class="empty-state" role="status">No recent Breakdowns match “{{ search }}”.</p>
    </template>
    <template v-else>
      <MoveBar v-if="moving" :name="moving.item.name" :busy="busy" :allowed="!!canCreate && moving.from.at(-1)?.id !== folder.id"
        :notice="moveNotice || undefined" @move="moveHere" @cancel="moving = undefined" />
      <div class="tools">
        <button v-if="!moving && documents" :disabled="locked" class="quiet open" @click="run(pick)">
          <FontAwesomeIcon :icon="faFolderOpen" /> Open another Breakdown
        </button>
        <div class="icons">
          <button v-if="canCreate" class="quiet icon-only" title="New folder" aria-label="New folder" :disabled="locked"
            @click="creating = !creating"><FontAwesomeIcon :icon="faFolderPlus" /></button>
          <button class="quiet icon-only" title="Refresh" aria-label="Refresh" :disabled="locked" @click="reload">
            <FontAwesomeIcon :icon="faRotateRight" :spin="busy || refreshing" />
          </button>
        </div>
      </div>
      <FolderTrail v-if="path.length > 1 || moving" label="Drive folders" :parts="trail" @open="navigate(path.slice(0, $event + 1))" />
      <FolderForm v-if="creating" :busy="busy" @create="run(() => create($event))" @cancel="creating = false" />
      <p v-if="searching && !moving" class="muted" role="status">
        {{ shownItems.length + (showShared ? shownShared.length : 0) ? 'Searching' : 'Nothing matches “' + search + '” in' }}
        “{{ folder.name }}”{{ showShared && sharedFiles.length ? ' and Shared with you' : '' }}. Folders inside it aren’t searched.
      </p>
      <p v-if="busy" class="visually-hidden" role="status">{{ starting ? 'Opening a new Breakdown…' : 'Loading Drive files…' }}</p>
      <p v-if="moving && !folders.length && moving.from.at(-1)?.id === folder.id && !busy" class="muted">
        {{ path.length > 1 ? 'Go up a level or create a new folder.' : 'Create a new folder to move this item into.' }}
      </p>
      <DriveDrafts v-if="unfinished.length" :drafts="unfinished" :disabled="locked" @open="editNew" @discard="run(() => discardDraft($event))" />
      <ul v-if="folders.length || path.length > 1" class="folder-tiles">
        <FolderTile v-if="path.length > 1" key="up" up :name="path.at(-2)!.name" :data-place="path.at(-2)!.id"
          :disabled="busy || !visited(path.slice(0, -1))" @open="navigate(path.slice(0, -1))" />
        <FolderTile v-for="file in folders" :key="file.id" :name="file.name" :data-drag="file.id" :data-place="file.id" :class="{ 'being-dragged': isDragged(file) }"
          :disabled="busy || moving?.item.id === file.id || !visited([...path, file])" @open="navigate([...path, file])">
          <ItemMenu v-if="!moving" :name="file.name" :busy="locked" :note="menuNote" :keep="!file.capabilities?.canTrash"
            :stays="saving ? staysDuringSave : undefined" @move="startMove(file)" @delete="removeListed(file)" />
        </FolderTile>
      </ul>
      <ul v-if="!moving && shownItems.length" class="tiles" :class="{ videos: !documents }">
        <template v-for="file in shownItems" :key="file.id">
          <BreakdownCard v-if="documents && isDocument(file)" :to="address(file)" :opening="isOpening(file)" :data-drag="file.id" :class="{ 'being-dragged': isDragged(file) }"
            :file-name="file.name" :breakdown="preview(file)" :detail="itemDetails.get(file.id)" :waiting="drafts.waiting(file)">
            <BreakdownMenu place="drive" :name="file.name" :busy="locked" :note="menuNote" :hidden="hiddenActions(file, true)" @choose="act($event, file)" />
          </BreakdownCard>
          <DriveVideoTile v-else :file="file" :data-drag="file.id" :class="{ 'being-dragged': isDragged(file) }" :busy="locked" :note="menuNote"
            :startable="!documents" :starting="startingFor === file.id" @start="startFor(file)" @move="startMove(file)" @delete="removeListed(file)" />
        </template>
      </ul>
      <div v-else-if="unread && !busy" class="empty-state">
        <p>“{{ folder.name }}” can’t be shown right now. {{ unread }}</p>
        <button :disabled="locked" @click="reload"><FontAwesomeIcon :icon="faRotateRight" /> Retry</button>
      </div>
      <p v-else-if="!items.length && !folders.length && !busy && !moving" class="empty-state">
        No files in your Drive folder “{{ folder.name }}” yet.
        <template v-if="!documents && path.length === 1">Videos you add to a Breakdown appear here.</template>
        <template v-if="canStart && !lapsed">
          Choose Create to start a Breakdown here{{ path.length === 1 ? ', or save one from this browser with Save to Google Drive' : '' }}.
        </template>
      </p>
      <section v-if="showShared && (shownShared.length || (sharedMessage && !sharedFiles.length))" class="shared">
        <h3><FontAwesomeIcon :icon="faUserGroup" /> Shared with you</h3>
        <p v-if="sharedMessage && !sharedFiles.length" class="muted">{{ sharedMessage }}</p>
        <ul class="tiles">
          <BreakdownCard v-for="file in shownShared" :key="file.id" :to="address(file, 'shared')" :opening="isOpening(file, 'shared')"
            :file-name="file.name" :breakdown="preview(file)" :detail="sharedDetails.get(file.id)" :waiting="drafts.waiting(file)">
            <BreakdownMenu place="drive" :name="file.name" :busy="locked" :note="menuNote" :hidden="hiddenActions(file, false)" @choose="act($event, file, 'shared')" />
          </BreakdownCard>
        </ul>
      </section>
    </template>
    <DragPreview ref="dragPreview" :name="dragged?.name" :point="point" :bin="bin" :over-bin="overBin" />
  </div>
</template>

<style scoped>
.shared h3 { display: flex; align-items: center; gap: 9px; margin: 24px 0 12px; font-size: 17px; }
.shared h3 svg { color: var(--accent); }
.library { min-width: 0; overflow-wrap: anywhere; outline: none; }
.tabs, .tools, .icons { display: flex; align-items: center; }
.tabs { gap: 20px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.tabs button { background: transparent; border: 0; }
.tabs button { padding: 12px 2px; border-radius: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); }
.tabs [aria-pressed="true"] { color: var(--accent-dark); border-color: var(--accent); }
.tabs button:hover { background: var(--accent-soft); }
.tools { margin: 5px 0; font-size: 14px; }
.tools .open { padding-left: 2px; }
.icons { margin-left: auto; }
.videos { grid-template-columns: repeat(auto-fill, minmax(min(225px, 100%), 1fr)); }
.empty-state { margin: 14px 0; }
@media (max-width: 500px) {
  .tabs { gap: 10px; }
  .tabs button { font-size: 13px; }
}
</style>
