<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faFolder, faFile, faFilm, faFolderPlus, faRotateRight, faClockRotateLeft,
  faUserGroup, faLinkSlash, faCircleInfo, faFileLines, faChevronRight, faFolderOpen, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import { children, DriveError, folderType, type DriveFile } from '../lib/drive'
import { accessChange, addFolder, checkPath, isDocument, moveItem } from '../lib/driveLibrary'
import { AccessLost } from '../lib/driveResponse'
import { exceedsVideoLimit, videoLimitLabel } from '../lib/videoSize'
import { UserFacingError } from '../lib/userFacingError'
import DriveThumbnail from './DriveThumbnail.vue'
import DriveItemMenu from './DriveItemMenu.vue'
import BreakdownCard from './BreakdownCard.vue'

const props = defineProps<{ workspace: Workspace; selecting?: boolean }>()
const emit = defineEmits<{ select: [file: DriveFile] }>()
const router = useRouter()
const target = props.workspace
const { drive, videos, breakdowns } = target
const lifetime = new AbortController()
const signal = AbortSignal.any([target.signal, lifetime.signal])
onBeforeUnmount(() => lifetime.abort())
const path = shallowRef(props.selecting ? [videos] : [...target.path])
const folder = computed(() => path.value.at(-1)!)
const documents = computed(() => path.value[0].id === breakdowns.id)
const files = shallowRef<DriveFile[]>([])
const moving = shallowRef<{ item: DriveFile; from: DriveFile[] }>()
const busy = ref(false)
const refreshing = ref(false)
const message = ref('')
const creating = ref(false)
const name = ref('')
const folderInput = ref<HTMLInputElement>()
async function toggleCreate() {
  creating.value = !creating.value
  name.value = ''
  await nextTick()
  folderInput.value?.focus()
}
const recent = shallowRef<DriveFile[]>([])
const moveNotice = computed(() => moving.value && accessChange(moving.value.from, path.value, !!moving.value.item.ownedByMe))
const canCreate = computed(() => folder.value.capabilities?.canAddChildren)

async function run(action: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    await action()
  } catch (cause) {
    if (!signal.aborted) message.value = cause instanceof UserFacingError ? cause.message : 'Drive request failed. Refresh and try again.'
  } finally {
    busy.value = false
  }
}

// Only the newest listing request may change the screen.
let latest = 0
async function browse(next: DriveFile[]) {
  creating.value = false
  const request = ++latest
  const checked = await checkPath(drive, next, signal)
  const items = await children(drive, checked.at(-1)!.id, signal)
  signal.throwIfAborted()
  // A folder that was left still gets its fresh listing remembered for next time.
  if (request !== latest) return target.listed(checked, items)
  path.value = checked
  files.value = items
  if (props.selecting) target.listed(checked, items)
  else target.browsed(checked, items)
}

/**
 * A visited folder shows its remembered listing at once and refreshes in the
 * background. Writes re-check Drive themselves, so nothing acts on the
 * remembered copy. A folder never visited loads before it shows.
 */
function navigate(next: DriveFile[]) {
  const remembered = target.remembered(next)
  if (!remembered || busy.value) return run(() => browse(next))
  creating.value = false
  message.value = ''
  path.value = next
  files.value = remembered
  if (!props.selecting) target.browsed(next, remembered, false)
  refreshing.value = true
  const request = browse(next)
  const current = latest
  request.catch(cause => {
    if (!signal.aborted && current === latest) {
      message.value = cause instanceof UserFacingError ? cause.message : 'Drive request failed. Refresh and try again.'
    }
  }).finally(() => {
    if (current === latest) refreshing.value = false
  })
}

/** Refresh always reads Drive before showing. */
function reload() {
  void run(() => browse(path.value))
  void refreshRecent()
  if (showShared.value) void refreshShared()
}

async function create() {
  if (!name.value.trim()) return
  await addFolder(drive, path.value, name.value.trim(), signal)
  signal.throwIfAborted()
  name.value = ''
  await browse(path.value)
}

async function move() {
  const choice = moving.value!
  const moved = await moveItem(drive, choice.from, choice.item, path.value, signal, warning => {
    if (!signal.aborted) message.value = warning
  })
  signal.throwIfAborted()
  target.moved(moved, choice.from.at(-1)!)
  files.value = [moved, ...files.value.filter(file => file.id !== moved.id)]
  moving.value = undefined
  await browse(path.value)
}

async function pick() {
  const selection = await target.pick(signal)
  if (!selection || signal.aborted) return
  const file = await drive.metadata(selection, signal)
  signal.throwIfAborted()
  if (!isDocument(file)) throw new DriveError('Select a Breakdown file in Google Picker.')
  if (!file.capabilities?.canDownload) throw new DriveError('Download denied. Ask the owner for access.')
  target.selected(file)
  await router.push({ name: 'drive', params: { fileId: file.id } })
}

interface SharedCard { id: string; file?: DriveFile; problem?: string }
const sharedCards = shallowRef<SharedCard[]>([])
let sharedRequest = 0
async function refreshShared() {
  const request = ++sharedRequest
  const queue = Array.from(target.shared.values()).values()
  sharedCards.value = []
  async function worker() {
    for (const ref of queue) {
      if (signal.aborted || request !== sharedRequest) return
      const card: SharedCard = { id: ref.id }
      try {
        const result = await target.documents.read(ref, true)
        card.file = result.file
      } catch (error) {
        card.problem = error instanceof AccessLost
          ? 'This Breakdown may be missing or no longer shared with you.'
          : 'Could not check this shared Breakdown. Refresh to retry.'
      }
      if (!signal.aborted && request === sharedRequest && target.shared.has(ref.id)) {
        sharedCards.value = [...sharedCards.value, card]
      }
    }
  }
  await Promise.all(Array.from({ length: 3 }, worker))
}
async function forget(id: string) {
  recentRequest++
  await target.forgetShared(id)
  if (signal.aborted) return
  sharedCards.value = sharedCards.value.filter(card => card.id !== id)
  recent.value = recent.value.filter(file => file.id !== id)
}

let recentRequest = 0
async function refreshRecent() {
  const request = ++recentRequest
  const checked = await Promise.all(target.recent.map(file => drive.metadata(file, signal).catch(() => undefined)))
  if (!signal.aborted && request === recentRequest) recent.value = checked.filter((file): file is DriveFile => !!file?.capabilities?.canDownload)
}

if (!props.selecting) void refreshRecent()
if (!props.selecting && documents.value && path.value.length === 1) {
  files.value = target.files
  target.documents.show(files.value)
} else void navigate(path.value)
// Discovery can confirm a newer root listing after a remembered one was shown.
watch(target.listing, () => {
  if (!props.selecting && documents.value && path.value.length === 1 && !busy.value && !moving.value) {
    files.value = target.files
  }
})
const showRecent = ref(false)
const showShared = computed(() => !props.selecting && !moving.value && !showRecent.value && documents.value && path.value.length === 1)
watch(showShared, visible => {
  if (visible) void refreshShared()
  else {
    sharedRequest++
    sharedCards.value = []
  }
}, { immediate: true })
const folders = computed(() => files.value.filter(file => file.mimeType === folderType))
const items = computed(() => files.value.filter(file => file.mimeType !== folderType
  && (!props.selecting || file.mimeType.startsWith('video/'))))

function startMove(item: DriveFile) {
  creating.value = false
  moving.value = { item, from: path.value }
}

function openLibrary(root: DriveFile) {
  showRecent.value = false
  void navigate([root])
}
</script>

<template>
  <div class="library">
    <div v-if="!selecting && !moving" class="tabs">
      <button :disabled="busy" :aria-pressed="documents && !showRecent" @click="openLibrary(breakdowns)">
        <FontAwesomeIcon :icon="faFileLines" /> {{ breakdowns.name }}
      </button>
      <button :disabled="busy" :aria-pressed="!documents && !showRecent" @click="openLibrary(videos)">
        <FontAwesomeIcon :icon="faFilm" /> {{ videos.name }}
      </button>
      <button v-if="recent.length || showRecent" :disabled="busy" :aria-pressed="showRecent" aria-label="Recent on Drive"
        @click="showRecent = true; creating = false; refreshRecent()">
        <FontAwesomeIcon :icon="faClockRotateLeft" /> Recent
      </button>
    </div>
    <div v-if="showRecent" class="recents">
      <RouterLink v-for="item in recent" :key="item.id" :to="{ name: 'drive', params: { fileId: item.id }, query: { from: 'recent' } }">
        <FontAwesomeIcon :icon="faFileLines" /> {{ item.name }} <FontAwesomeIcon :icon="faChevronRight" />
      </RouterLink>
      <p v-if="!recent.length" class="muted">No recent Breakdowns available.</p>
    </div>
    <template v-else>
      <div v-if="moving" class="move">
        <strong>Choose a folder for “{{ moving.item.name }}”</strong>
        <button class="primary" :disabled="busy || !canCreate || moving.from.at(-1)?.id === folder.id" @click="run(move)">Move here</button>
        <button :disabled="busy" @click="moving = undefined">Cancel move</button>
        <p v-if="moveNotice" class="notice" role="status"><FontAwesomeIcon :icon="faCircleInfo" /> {{ moveNotice }}</p>
      </div>
      <div class="tools">
        <button v-if="!selecting && !moving && documents" :disabled="busy" class="open" @click="run(pick)">
          <FontAwesomeIcon :icon="faFolderOpen" /> Open another Breakdown
        </button>
        <strong v-else-if="selecting">Your {{ videos.name }} folder</strong>
        <span v-else-if="!moving" class="muted">To use a video, open a Breakdown and choose Add video in the editor.</span>
        <div class="icons">
          <button v-if="!selecting && canCreate" title="New folder" aria-label="New folder" :disabled="busy"
            @click="toggleCreate"><FontAwesomeIcon :icon="faFolderPlus" /></button>
          <button title="Refresh" aria-label="Refresh" :disabled="busy" @click="reload">
            <FontAwesomeIcon :icon="faRotateRight" :spin="busy || refreshing" />
          </button>
        </div>
      </div>
      <nav v-if="path.length > 1 || moving" aria-label="Drive folders">
        <template v-for="(part, i) in path" :key="part.id">
          <FontAwesomeIcon v-if="i" :icon="faChevronRight" />
          <strong v-if="i === path.length - 1" aria-current="location">{{ part.name }}</strong>
          <button v-else :disabled="busy" @click="navigate(path.slice(0, i + 1))">{{ part.name }}</button>
        </template>
      </nav>
      <form v-if="creating" @submit.prevent="run(create)" @keydown.esc="creating = false">
        <input ref="folderInput" v-model="name" :disabled="busy" type="text" aria-label="Folder name" placeholder="Folder name" required />
        <button class="primary" :disabled="busy || !name.trim()">Create folder</button>
        <button type="button" aria-label="Cancel" :disabled="busy" @click="creating = false"><FontAwesomeIcon :icon="faXmark" /></button>
      </form>
      <p v-if="message" role="alert">{{ message }}</p>
      <p v-if="busy" class="visually-hidden" role="status">Loading Drive files…</p>
      <p v-if="moving && !folders.length && moving.from.at(-1)?.id === folder.id && !busy" class="muted">
        {{ path.length > 1 ? 'Go up a level or create a new folder.' : 'Create a new folder to move this item into.' }}
      </p>
      <ul v-if="folders.length" class="folders">
        <li v-for="file in folders" :key="file.id" class="tile">
          <button class="file" :disabled="busy || moving?.item.id === file.id" @click="navigate([...path, file])">
            <FontAwesomeIcon :icon="faFolder" /> {{ file.name }} <FontAwesomeIcon :icon="faChevronRight" />
          </button>
          <DriveItemMenu v-if="!moving && !selecting" :name="file.name" :busy="busy" @move="startMove(file)" />
        </li>
      </ul>
      <ul v-if="!moving && items.length" class="grid" :class="{ videos: !documents && !selecting }">
        <template v-for="file in items" :key="file.id">
          <BreakdownCard v-if="documents && isDocument(file)" :to="{ name: 'drive', params: { fileId: file.id } }"
            :file-name="file.name" :breakdown="target.documents.preview(file.id)">
            <DriveItemMenu :name="file.name" :busy="busy" @move="startMove(file)" />
          </BreakdownCard>
          <li v-else-if="selecting" class="panel tile">
            <button class="file" :disabled="busy || exceedsVideoLimit(Number(file.size))" @click="emit('select', file)">
              <DriveThumbnail :file="file" compact />
              <span>{{ file.name }}<small v-if="exceedsVideoLimit(Number(file.size))">Over {{ videoLimitLabel }}</small></span>
            </button>
          </li>
          <li v-else class="panel video-tile">
            <DriveThumbnail v-if="file.mimeType.startsWith('video/')" :file="file" />
            <div class="tile">
              <span class="file">
                <FontAwesomeIcon v-if="!file.mimeType.startsWith('video/')" :icon="faFile" />
                {{ file.name }}
              </span>
              <DriveItemMenu :name="file.name" :busy="busy" @move="startMove(file)" />
            </div>
          </li>
        </template>
      </ul>
      <p v-else-if="!folders.length && !busy && !message && !moving" class="muted">
        <template v-if="selecting">No videos here yet. Upload one or browse Drive.</template>
        <template v-else>
          No files in your Drive folder “{{ folder.name }}” yet.
          <template v-if="documents && path.length === 1">Create a local Breakdown, then choose Save to Google Drive in the editor.</template>
        </template>
      </p>
      <section v-if="showShared && sharedCards.length" class="shared">
        <h3><FontAwesomeIcon :icon="faUserGroup" /> Shared with you</h3>
        <ul class="grid">
          <template v-for="card in sharedCards" :key="card.id">
            <BreakdownCard v-if="card.file" :to="{ name: 'drive', params: { fileId: card.id }, query: { from: 'shared' } }"
              :file-name="card.file.name" :breakdown="target.documents.preview(card.id)">
              <button @click="forget(card.id)">Forget</button>
            </BreakdownCard>
            <li v-else class="panel lost">
              <p><FontAwesomeIcon :icon="faLinkSlash" /> {{ card.problem }}</p>
              <RouterLink :to="{ name: 'drive', params: { fileId: card.id }, query: { from: 'shared' } }"><FontAwesomeIcon :icon="faRotateRight" /> Retry access</RouterLink>
              <button @click="forget(card.id)">Forget</button>
            </li>
          </template>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.shared h3 { display: flex; align-items: center; gap: 9px; margin: 24px 0 12px; font-size: 17px; }
.shared h3 svg, .notice svg { color: var(--accent); }
.shared button { color: var(--muted); background: transparent; border: 0; padding: 8px; font-size: 13px; }
.shared button:hover { background: var(--accent-soft); color: var(--accent-dark); }
.lost { padding: 16px 18px 10px; font-size: 14px; }
.lost p { margin: 0 0 8px; }
.lost p svg { color: var(--muted); margin-right: 4px; }
.lost a { font-weight: 600; text-decoration: none; margin-right: 12px; }
.lost a:hover { text-decoration: underline; }
.library { min-width: 0; overflow-wrap: anywhere; }
.tabs, .tools, nav, .icons, .move, form, .tile, .recents a { display: flex; align-items: center; }
.tabs { gap: 20px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.tabs button, .tools button, nav button, .file { background: transparent; border: 0; color: var(--accent); }
.tabs button { padding: 12px 2px; border-radius: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); }
.tabs [aria-pressed="true"] { color: var(--accent-dark); border-color: var(--accent); }
.tabs button:hover, .tools button:hover, button.file:hover, .recents a:hover { background: var(--accent-soft); }
.tools { margin: 5px 0; font-size: 14px; }
.tools .open { padding-left: 2px; }
.icons { margin-left: auto; }
.icons button { padding: 0; width: 40px; height: 40px; font-size: 16px; }
.tile { padding-right: 5px; }
nav, .move, form { gap: 8px; flex-wrap: wrap; font-size: 14px; margin-bottom: 12px; }
nav button { padding: 4px 0; text-decoration: underline; }
nav svg { color: var(--muted); font-size: 11px; }
.move { background: var(--accent-soft); padding: 12px; margin-top: 12px; }
.move strong { margin-right: auto; }
.move .notice { flex-basis: 100%; margin: 0; }
form input { flex: 1; width: 0; min-width: 110px; }
.grid, .folders { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 16px; }
.videos { grid-template-columns: repeat(auto-fill, minmax(min(225px, 100%), 1fr)); }
.video-tile { min-width: 0; align-self: start; }
.video-tile .tile { border: 0; }
.folders { margin-bottom: 14px; gap: 8px; }
.tile { min-width: 0; border-radius: 9px; background: var(--paper); border: 1px solid var(--line); }
.file { flex: 1; display: flex; align-items: center; gap: 10px; padding: 12px 14px; text-align: left; justify-content: flex-start; white-space: normal; font-size: 14px; font-weight: 600; color: var(--ink); min-width: 0; }
.file small { display: block; color: var(--danger); }
.file svg, .recents svg { color: var(--accent); font-size: 17px; }
.file svg + svg, .recents svg + svg { margin-left: auto; color: var(--muted); font-size: 12px; }
.recents a { padding: 14px 6px; gap: 10px; border-bottom: 1px solid var(--line); text-decoration: none; }
[role="alert"] { color: var(--danger); }
@media (max-width: 500px) {
  .tabs { gap: 10px; }
  .tabs button { font-size: 13px; }
}
</style>
