<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFolder, faFile } from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import { children, DriveError, folderType, type DriveFile } from '../lib/drive'
import { checkPath, isDocument, moveItem } from '../lib/driveLibrary'
import { UserFacingError } from '../lib/userFacingError'
import BreakdownCard from './BreakdownCard.vue'

const props = defineProps<{ workspace: Workspace; selecting?: boolean }>()
const emit = defineEmits<{ select: [file: DriveFile] }>()
const router = useRouter()
const target = props.workspace
const { drive, videos, breakdowns } = target
const lifetime = new AbortController()
const signal = AbortSignal.any([target.signal, lifetime.signal])
onBeforeUnmount(() => lifetime.abort())
const path = shallowRef(props.selecting ? [videos] : target.path)
const folder = computed(() => path.value.at(-1)!)
const documents = computed(() => path.value[0].id === breakdowns.id)
const files = shallowRef<DriveFile[]>([])
const moving = shallowRef<{ item: DriveFile; from: DriveFile[] }>()
const busy = ref(false)
const message = ref('')
const creating = ref(false)
const name = ref('')
const recent = shallowRef<DriveFile[]>([])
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

async function browse(next: DriveFile[]) {
  creating.value = false
  const checked = await checkPath(drive, next, signal)
  const items = await children(drive, checked.at(-1)!.id, signal)
  signal.throwIfAborted()
  path.value = checked
  files.value = items
  if (!props.selecting) {
    target.path = checked
    if (documents.value && checked.length === 1) target.files = items
    target.documents.show(documents.value ? items : [])
    if (documents.value) {
      for (const item of items.filter(isDocument)) target.known.set(item.id, item)
    }
  }
}

function navigate(next: DriveFile[]) {
  return run(() => browse(next))
}

async function create() {
  if (!name.value.trim()) return
  const folderName = name.value.trim()
  const current = (await checkPath(drive, path.value, signal)).at(-1)!
  signal.throwIfAborted()
  if (!current.capabilities?.canAddChildren) throw new DriveError('Folder creation denied. Refresh Drive.')
  await drive.createFolder(current.id, folderName)
  signal.throwIfAborted()
  name.value = ''
  await browse(path.value)
}

async function move() {
  const choice = moving.value!
  const moved = await moveItem(drive, choice.from, choice.item, path.value, signal)
  signal.throwIfAborted()
  if (choice.from.at(-1)?.id === breakdowns.id) target.files = target.files.filter(item => item.id !== moved.id)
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
  target.known.set(file.id, file)
  await router.push({ name: 'drive', params: { fileId: file.id } })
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
</script>

<template>
  <div class="library">
    <div v-if="recent.length" class="row">
      <strong>Recent on Drive</strong>
      <RouterLink v-for="item in recent" :key="item.id" :to="{ name: 'drive', params: { fileId: item.id }, query: { from: 'recent' } }">{{ item.name }}</RouterLink>
    </div>
    <div v-if="!selecting" class="row">
      <strong>Workspace</strong>
      <button :disabled="busy || !!moving" :aria-pressed="documents" @click="navigate([breakdowns])">{{ breakdowns.name }}</button>
      <button :disabled="busy || !!moving" :aria-pressed="!documents" @click="navigate([videos])">{{ videos.name }}</button>
      <button :disabled="busy || !!moving" @click="run(pick)">Open with Google Picker</button>
    </div>
    <nav class="row" aria-label="Drive folders">
      {{ target.root.name }}
      <template v-for="(part, i) in path" :key="part.id">
        / <button class="small" :disabled="busy" @click="navigate(path.slice(0, i + 1))">{{ part.name }}</button>
      </template>
      <button class="small" :disabled="busy" @click="navigate(path); refreshRecent()">Refresh</button>
      <button v-if="!selecting && canCreate" class="small" :disabled="busy" @click="creating = !creating">New folder</button>
    </nav>
    <form v-if="creating" class="row" @submit.prevent="run(create)">
      <input v-model="name" :disabled="busy" aria-label="Folder name" placeholder="Folder name" required />
      <button :disabled="busy || !name.trim()">Create folder</button>
    </form>
    <div v-if="moving" class="row">
      Move “{{ moving.item.name }}” to this folder?
      <button :disabled="busy || !canCreate || moving.from.at(-1)?.id === folder.id" @click="run(move)">Move here</button>
      <button :disabled="busy" @click="moving = undefined">Cancel move</button>
    </div>
    <p v-if="message" role="alert">{{ message }}</p>
    <p v-if="busy" role="status">Working…</p>
    <ul v-if="files.length" class="grid">
      <template v-for="file in files" :key="file.id">
        <BreakdownCard v-if="documents && isDocument(file)" :to="{ name: 'drive', params: { fileId: file.id } }"
          :file-name="file.name" :breakdown="target.documents.preview(file.id)">
          <button v-if="!moving" class="small" :disabled="busy" @click="moving = { item: file, from: path }">Move</button>
        </BreakdownCard>
        <li v-else class="panel tile">
          <button v-if="file.mimeType === folderType" class="file" :disabled="busy || moving?.item.id === file.id" @click="navigate([...path, file])">
            <FontAwesomeIcon :icon="faFolder" /> {{ file.name }}
          </button>
          <button v-else-if="selecting && file.mimeType.startsWith('video/')" :disabled="busy" @click="emit('select', file)">{{ file.name }}</button>
          <span v-else class="file"><FontAwesomeIcon :icon="faFile" /> {{ file.name }}</span>
          <button v-if="!moving && !selecting" class="small" :disabled="busy" @click="moving = { item: file, from: path }">Move</button>
        </li>
      </template>
    </ul>
    <p v-else-if="!busy && !message" class="muted">No files in your Drive folder “{{ folder.name }}” yet.</p>
  </div>
</template>

<style scoped>
.library { min-width: 0; overflow-wrap: anywhere; }
.row, .tile { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 12px 0; }
.tile { align-self: start; justify-content: space-between; padding: 12px; margin: 0; }
.file { display: flex; gap: 8px; align-items: center; font-weight: 600; border: 0; }
.file svg { color: var(--accent); }
button { white-space: normal; max-width: 100%; }
[aria-pressed="true"] { background: var(--accent); color: white; }
.grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 16px; }
</style>
