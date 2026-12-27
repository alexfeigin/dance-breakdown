<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFolderPlus, faLaptop } from '@fortawesome/free-solid-svg-icons'
import { deleteLocal } from '../composables/deleting'
import { openFolder, showFolder } from '../composables/localFolder'
import { createFolder, existingFolder, foldersIn, moveBreakdown, moveFolder, routeKey, state } from '../composables/store'
import type { BreakdownAction } from '../lib/breakdownActions'
import { matchesSearch } from '../lib/breakdownSearch'
import { isInside, pathLabel, samePath, type FolderPath } from '../lib/folders'
import type { Breakdown } from '../lib/types'
import { UserFacingError } from '../lib/userFacingError'
import AppMessage from './AppMessage.vue'
import BreakdownCard from './BreakdownCard.vue'
import CreateButton from './CreateButton.vue'
import BreakdownMenu from './BreakdownMenu.vue'
import ItemMenu from './ItemMenu.vue'
import FolderForm from './FolderForm.vue'
import FolderTile from './FolderTile.vue'
import FolderTrail from './FolderTrail.vue'
import MoveBar from './MoveBar.vue'

const props = defineProps<{
  search: string
  /** Actions a Breakdown can't be used for right now, with the reasons. */
  unavailable: (breakdown: Breakdown) => Partial<Record<BreakdownAction, string>> | undefined
}>()
const emit = defineEmits<{ create: []; choose: [action: BreakdownAction, breakdown: Breakdown] }>()

type Moving = { name: string; from: FolderPath } & ({ breakdown: Breakdown } | { folder: FolderPath })
const moving = shallowRef<Moving>()
const creating = ref(false)
const message = ref('')

const searching = computed(() => !moving.value && !!props.search.trim())
/** A search covers every folder, so inside one it would be unclear where a new Breakdown goes. */
const canStart = computed(() => !moving.value && (!searching.value || !openFolder.value.length))
const folders = computed(() => foldersIn(openFolder.value))
/** A search covers every folder. */
const shown = computed(() => state.breakdowns
  .filter(item => searching.value ? matchesSearch(props.search, item) : samePath(item.folder ?? [], openFolder.value))
  .sort((a, b) => b.updatedAt - a.updatedAt))
const trail = computed(() => ['On this browser', ...openFolder.value].map(name => ({ name })))

function open(path: FolderPath) {
  creating.value = false
  message.value = ''
  showFolder(path)
}
function attempt(action: () => void) {
  message.value = ''
  try {
    action()
  } catch (cause) {
    if (!(cause instanceof UserFacingError)) throw cause
    message.value = cause.message
  }
}
function create(name: string) {
  attempt(() => {
    createFolder(openFolder.value, name)
    creating.value = false
  })
}
function start(item: Moving) {
  open(item.from)
  moving.value = item
}
function move() {
  const item = moving.value!
  attempt(() => {
    if ('breakdown' in item) moveBreakdown(item.breakdown, openFolder.value)
    else moveFolder(item.folder, openFolder.value)
    moving.value = undefined
  })
}
function act(action: BreakdownAction, breakdown: Breakdown) {
  if (action === 'move') start({ name: breakdown.title || 'Untitled Breakdown', from: breakdown.folder ?? [], breakdown })
  else if (action === 'delete') void remove(breakdown)
  else emit('choose', action, breakdown)
}
const heading = ref<HTMLElement>()
async function remove(item: Breakdown | FolderPath) {
  message.value = ''
  if (!await deleteLocal(item)) return
  await nextTick()
  // The focus was on the tile that is gone.
  if (document.activeElement === document.body) heading.value?.focus({ preventScroll: true })
}
/** Moving or deleting the folder would take a Breakdown along that is being saved. */
const saving = (path: FolderPath) => state.breakdowns.some(item => item.folder && isInside(item.folder, path) && props.unavailable(item)?.move)
/** Another tab can delete or move the item meanwhile, and a save to Drive removes it. */
const gone = computed(() => {
  const item = moving.value
  return !!item && ('breakdown' in item ? !state.breakdowns.includes(item.breakdown) : !samePath(existingFolder(item.folder), item.folder))
})
watch(gone, now => { if (now) moving.value = undefined })
</script>

<template>
  <section class="local">
    <div class="heading">
      <h2 ref="heading" tabindex="-1"><FontAwesomeIcon :icon="faLaptop" /> On this browser</h2>
      <CreateButton v-if="canStart" place="on this browser" @click="emit('create')" />
      <button v-if="!searching" class="quiet icon-only new-folder" title="New folder" aria-label="New folder" @click="creating = !creating; message = ''">
        <FontAwesomeIcon :icon="faFolderPlus" />
      </button>
    </div>
    <slot />
    <MoveBar v-if="moving" :name="moving.name" :allowed="!samePath(moving.from, openFolder)" @move="move" @cancel="moving = undefined; message = ''" />
    <template v-if="!searching">
      <FolderTrail v-if="openFolder.length || moving" label="Local folders" :parts="trail" @open="open(openFolder.slice(0, $event))" />
      <FolderForm v-if="creating" @create="create" @cancel="creating = false" />
    </template>
    <AppMessage v-if="message" tone="error">{{ message }}</AppMessage>
    <p v-if="moving && !folders.length && samePath(moving.from, openFolder)" class="muted">
      {{ openFolder.length ? 'Go up a level or create a new folder.' : 'Create a new folder to move this item into.' }}
    </p>
    <ul v-if="!searching && folders.length" class="folders">
      <FolderTile v-for="path in folders" :key="JSON.stringify(path)" :name="path.at(-1)!"
        :disabled="!!moving && 'folder' in moving && samePath(moving.folder, path)" @open="open(path)">
        <ItemMenu v-if="!moving" :name="path.at(-1)!" :busy="saving(path)"
          :note="saving(path) ? 'A Breakdown in it is being saved to Google Drive.' : undefined" @move="start({ name: path.at(-1)!, from: openFolder, folder: path })" @delete="remove(path)" />
      </FolderTile>
    </ul>
    <template v-if="!moving">
      <div v-if="searching && !shown.length && state.breakdowns.length" class="empty-state">No Breakdowns match “{{ search }}”.</div>
      <div v-else-if="!state.breakdowns.length && !openFolder.length" class="empty-state">
        No Local Breakdowns yet. Create one or import a JSON file from Backup.
      </div>
      <div v-else-if="!shown.length && !folders.length" class="empty-state">Nothing in “{{ openFolder.at(-1) }}” yet.</div>
      <ul class="grid">
        <BreakdownCard v-for="breakdown in shown" :key="breakdown.id" :breakdown="breakdown"
          :folder="searching && breakdown.folder ? pathLabel(breakdown.folder) : undefined"
          :to="{ name: 'breakdown', params: { id: routeKey(breakdown) } }">
          <BreakdownMenu place="browser" :name="breakdown.title || 'Untitled Breakdown'"
            :unavailable="unavailable(breakdown)" @choose="act($event, breakdown)" />
        </BreakdownCard>
      </ul>
    </template>
  </section>
</template>

<style scoped>
.local { min-width: 0; overflow-wrap: anywhere; }
.heading { display: flex; align-items: center; gap: 10px; }
h2 { font-size: 18px; outline: none; }
h2 svg { color: var(--accent); margin-right: 4px; font-size: .9em; }
.new-folder { margin-left: auto; }
.grid, .folders { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 16px; }
.folders { margin-bottom: 14px; gap: 8px; }
.empty-state { margin-bottom: 16px; }
</style>
