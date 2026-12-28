<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowLeft, faCloud, faFile, faFilm, faFolder, faLaptop, faListOl, faTrashCan, faTrashCanArrowUp } from '@fortawesome/free-solid-svg-icons'
import LocalSaveStatus from '../components/LocalSaveStatus.vue'
import { confirmForever, deleteForeverInDrive, itemName, restoredMessage, restoreInDrive } from '../composables/deleting'
import { driveSession, type Workspace } from '../composables/drive'
import { tell } from '../composables/messages'
import { deleteLocalForever, localTrash, restoreLocal } from '../composables/store'
import { folderType, type DriveFile } from '../lib/drive/drive'
import { isDocument } from '../lib/drive/driveLibrary'
import { keptFor } from '../lib/local/localTrash'
import { explain } from '../lib/userFacingError'

const { workspace, lapsed, connecting, connect, cancel } = driveSession
const lifetime = new AbortController()
onMounted(driveSession.prepare)
onBeforeUnmount(() => lifetime.abort())

interface Item {
  id: string
  name: string
  icon: typeof faFile
  deletedAt?: number
  /** Returns whether it went to the top level, because its folder is gone. Without it, this account may not. */
  restore?: () => Promise<boolean>
  /** What the question says goes with it, and the deletion itself. */
  forever?: { note: string; run: () => Promise<void> }
}
const local = computed<Item[]>(() => localTrash.value.map(({ id, name, folder, deletedAt }) => ({
  id, name, deletedAt, icon: folder ? faFolder : faListOl,
  restore: async () => (await restoreLocal(id)).moved,
  forever: { note: folder ? ' with everything in it' : '', run: () => deleteLocalForever(id) },
})))

/** The app's own record of when it deleted the file. One that is too old is from an earlier deletion. */
function deletedAt(file: DriveFile) {
  const time = Date.parse(file.appProperties?.deletedAt ?? '')
  return Date.now() - time <= keptFor ? time : undefined
}
/** With the workspace they are in, so nothing that began with one account goes on with another. */
const listed = shallowRef<{ target: Workspace; files: DriveFile[] }>()
const drive = computed<Item[]>(() => (listed.value?.files ?? []).map(file => {
  const { target } = listed.value!
  const folder = file.mimeType === folderType
  return {
    id: file.id, name: itemName(file), deletedAt: deletedAt(file),
    icon: folder ? faFolder : isDocument(file) ? faListOl : file.mimeType.startsWith('video/') ? faFilm : faFile,
    restore: file.capabilities?.canUntrash ? () => restoreInDrive(target, file) : undefined,
    forever: file.capabilities?.canDelete ? {
      note: folder ? ' from Google Drive with everything in it. That includes files this app can’t see, and items deleted from it earlier' : ' from Google Drive',
      run: () => deleteForeverInDrive(target, file),
    } : undefined,
  }
}))

/** Why the list isn't here. */
const problem = ref('')
const loading = ref(false)
let latest = 0
async function load() {
  const target = workspace.value
  const request = ++latest
  problem.value = ''
  loading.value = !!target
  if (!target) return void (listed.value = undefined)
  try {
    const files = await target.trash(lifetime.signal)
    // A later request, or another account, has its own answer.
    if (request === latest) listed.value = { target, files }
  } catch (cause) {
    if (request === latest && !target.signal.aborted) problem.value = explain(cause) ?? 'Check your connection.'
  } finally {
    if (request === latest) loading.value = false
  }
}
watch(workspace, () => {
  listed.value = undefined
  void load()
}, { immediate: true })
/** Something was deleted, restored or changed here or in Drive. */
watch(() => workspace.value?.listing.value, () => void load())

type Place = 'local' | 'drive'
const headings: Partial<Record<Place, HTMLElement>> = {}
const busy = ref('')
async function run(place: Place, item: Item, action: () => Promise<string>, failed: string) {
  if (busy.value) return
  busy.value = item.id
  const signal = place === 'drive' ? listed.value?.target.accountSignal : undefined
  try {
    tell(await action(), { signal })
  } catch (cause) {
    tell(failed + ' ' + (explain(cause) ?? 'It is not certain whether this worked. Check the list.'), { tone: 'error', signal })
  } finally {
    busy.value = ''
  }
  if (place === 'drive') await load()
  await nextTick()
  // The row had the focus and is gone.
  if (document.activeElement === document.body) headings[place]?.focus({ preventScroll: true })
}
const restore = (place: Place, item: Item) =>
  run(place, item, async () => restoredMessage(item.name, await item.restore!()), '“' + item.name + '” was not restored.')
async function deleteForever(place: Place, item: Item) {
  const signal = AbortSignal.any([lifetime.signal, ...place === 'drive' && listed.value ? [listed.value.target.signal] : []])
  if (busy.value || !await confirmForever(item.name, item.forever!.note, signal) || signal.aborted) return
  await run(place, item, async () => {
    await item.forever!.run()
    return '“' + item.name + '” deleted forever.'
  }, '“' + item.name + '” was not deleted.')
}

const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long' })
const places = computed(() => [
  { key: 'local' as const, title: 'On this browser', icon: faLaptop, items: local.value },
  { key: 'drive' as const, title: 'Google Drive', icon: faCloud, items: drive.value },
])
</script>

<template>
  <div class="page">
    <RouterLink to="/"><FontAwesomeIcon :icon="faArrowLeft" /> All Breakdowns</RouterLink>
    <h1>Trash</h1>
    <p class="muted">Items are deleted forever after 30 days in the trash.</p>
    <section v-for="{ key, title, icon, items } in places" :key="key" :aria-label="title">
      <h2 :ref="el => { headings[key] = el as HTMLElement }" tabindex="-1">
        <FontAwesomeIcon :icon="icon" /> {{ title }}
      </h2>
      <LocalSaveStatus v-if="key === 'local'" class="save-state" />
      <template v-if="key === 'drive'">
        <template v-if="!workspace">
          <p class="muted">Connect to see what was deleted in Google Drive.</p>
          <button v-if="connecting" type="button" @click="cancel">Cancel sign-in</button>
          <button v-else type="button" @click="connect"><FontAwesomeIcon :icon="faCloud" /> {{ lapsed ? 'Reconnect' : 'Google Drive' }}</button>
        </template>
        <p v-if="problem" class="muted">The trash of Google Drive can’t be shown right now. {{ problem }} <button type="button" class="small" @click="load">Retry</button></p>
        <p v-else-if="loading && !listed" class="muted">Loading…</p>
      </template>
      <ul v-if="items.length">
        <li v-for="item in items" :key="item.id" class="panel">
          <FontAwesomeIcon :icon="item.icon" fixed-width />
          <span class="name">{{ item.name }}<small v-if="item.deletedAt" class="muted">Deleted {{ day.format(item.deletedAt) }}</small></span>
          <span class="buttons">
            <button v-if="item.restore" type="button" class="small" :disabled="!!busy" :aria-label="'Restore ' + item.name" @click="restore(key, item)">
              <FontAwesomeIcon :icon="faTrashCanArrowUp" /> Restore
            </button>
            <button v-if="item.forever" type="button" class="small quiet danger-text" :disabled="!!busy" :aria-label="'Delete ' + item.name + ' forever'" @click="deleteForever(key, item)">
              <FontAwesomeIcon :icon="faTrashCan" /> Delete forever
            </button>
          </span>
        </li>
      </ul>
      <p v-else-if="key === 'local' || listed" class="muted">Nothing in the trash.</p>
    </section>
  </div>
</template>

<style scoped>
h1 { margin: 12px 0 4px; }
h2 { display: inline-block; font-size: 18px; outline: none; }
.save-state { margin-left: 10px; }
h2 svg { color: var(--accent); margin-right: 4px; font-size: .9em; }
section { margin-top: 24px; }
ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 8px; }
li { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; }
li > svg { color: var(--accent); flex: none; }
.name { flex: 1 1 180px; min-width: 0; overflow-wrap: anywhere; }
.name small { display: block; }
.buttons { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
</style>
