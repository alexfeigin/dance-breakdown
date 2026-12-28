<script setup lang="ts">
import { computed, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFolderPlus, faLaptop } from '@fortawesome/free-solid-svg-icons'
import { deleteLocal } from '../composables/deleting'
import { openFolder, showFolder } from '../composables/localFolder'
import { moveLocal } from '../composables/moving'
import { createFolder, existingFolder, foldersIn, routeKey, state, waitingVersion } from '../composables/store'
import { useTileDrag } from '../composables/tileDrag'
import type { BreakdownAction } from '../lib/breakdown/breakdownActions'
import { matchesSearch } from '../lib/breakdown/breakdownSearch'
import { isInside, pathLabel, samePath, type FolderPath } from '../lib/breakdown/folders'
import type { Breakdown } from '../lib/breakdown/types'
import { explain } from '../lib/userFacingError'
import { tell } from '../composables/messages'
import LocalSaveStatus from './LocalSaveStatus.vue'
import BreakdownCard from './BreakdownCard.vue'
import CreateButton from './CreateButton.vue'
import DragPreview from './DragPreview.vue'
import BreakdownMenu from './BreakdownMenu.vue'
import ItemMenu from './ItemMenu.vue'
import FolderForm from './FolderForm.vue'
import FolderTile from './FolderTile.vue'
import FolderTrail from './FolderTrail.vue'
import MoveBar from './MoveBar.vue'
import { breakdownTitle } from '../lib/wording'
import { catchFocus } from '../composables/focus'

const props = defineProps<{
  search: string
  /** Actions a Breakdown can't be used for right now, with the reasons. */
  unavailable: (breakdown: Breakdown) => Partial<Record<BreakdownAction, string>> | undefined
}>()
const emit = defineEmits<{ create: []; choose: [action: BreakdownAction, breakdown: Breakdown] }>()

type Moving = { name: string; from: FolderPath; item: Breakdown | FolderPath }
const moving = shallowRef<Moving>()
const creating = ref(false)
/** What is wrong with the name of the new folder. */
const nameProblem = ref('')

const searching = computed(() => !moving.value && !!props.search.trim())
/** A search covers every folder, so inside one it would be unclear where a new Breakdown goes. */
const canStart = computed(() => !moving.value && (!searching.value || !openFolder.value.length))
const folders = computed(() => foldersIn(openFolder.value))
/** A search covers every folder. */
const shown = computed(() => state.breakdowns
  .filter(item => searching.value ? matchesSearch(props.search, item) : samePath(item.folder ?? [], openFolder.value))
  .sort((a, b) => b.updatedAt - a.updatedAt))
const place = (path: FolderPath) => JSON.stringify(path)
const trail = computed(() => ['On this browser', ...openFolder.value].map((name, i) => ({ name, place: place(openFolder.value.slice(0, i)) })))
/** The folder that the first tile goes up to. */
const parent = computed(() => openFolder.value.length ? openFolder.value.slice(0, -1) : undefined)

function open(path: FolderPath) {
  creating.value = false
  showFolder(path)
}
/** Returns why it didn't work, if the user can do something about it. */
function attempt(action: () => void) {
  try {
    action()
  } catch (cause) {
    const why = explain(cause)
    if (!why) throw cause
    return why
  }
}
function moveTo(item: Moving, to: FolderPath) {
  const problem = attempt(() => moveLocal(item.item, to))
  if (problem) tell('“' + item.name + '” was not moved. ' + problem, { tone: 'error' })
  return !problem
}
watch(creating, () => { nameProblem.value = '' })
function create(name: string) {
  nameProblem.value = attempt(() => createFolder(openFolder.value, name)) ?? ''
  if (!nameProblem.value) creating.value = false
}
const isFolder = (item: Breakdown | FolderPath): item is FolderPath => 'length' in item
const moveOf = (item: Breakdown | FolderPath): Moving => isFolder(item)
  ? { name: item.at(-1)!, from: item.slice(0, -1), item } : { name: breakdownTitle(item.title), from: item.folder ?? [], item }
function start(item: Moving) {
  open(item.from)
  moving.value = item
}
function move() {
  if (moveTo(moving.value!, openFolder.value)) moving.value = undefined
}
function act(action: BreakdownAction, breakdown: Breakdown) {
  if (action === 'move') start(moveOf(breakdown))
  else if (action === 'delete') void remove(breakdown)
  else emit('choose', action, breakdown)
}
const heading = useTemplateRef('heading')
async function remove(item: Breakdown | FolderPath) {
  if (await deleteLocal(item)) await catchFocus(() => heading.value)
}
/** Moving or deleting the folder would take a Breakdown along that is being saved. */
const saving = (path: FolderPath) => state.breakdowns.some(item => item.folder && isInside(item.folder, path) && props.unavailable(item)?.move)
/** Another tab can delete or move the item meanwhile, and a save to Drive removes it. */
const exists = (item: Breakdown | FolderPath) => isFolder(item) ? samePath(existingFolder(item), item) : state.breakdowns.includes(item)
watch(() => moving.value && !exists(moving.value.item), now => { if (now) moving.value = undefined })

const root = useTemplateRef('root')
const dragPreview = useTemplateRef<InstanceType<typeof DragPreview>>('dragPreview')
const { dragged, point, bin, overBin, cancel } = useTileDrag<Moving, FolderPath>(root, dragPreview, {
  item(id) {
    if (moving.value || searching.value) return
    const folder = folders.value.find(path => place(path) === id)
    const item = folder ?? shown.value.find(breakdown => breakdown.id === id)
    if (!item || (isFolder(item) ? saving(item) : props.unavailable(item)?.move)) return
    creating.value = false
    const found = moveOf(item)
    return { name: found.name, item: found }
  },
  place(key, { item }) {
    const path = JSON.parse(key) as FolderPath
    return isFolder(item) && isInside(path, item) ? undefined : { key, path }
  },
  open,
  drop(held, into = openFolder.value) {
    if (!samePath(into, held.from)) moveTo(held, into)
  },
  deletable: ({ item }) => isFolder(item) ? !saving(item) : !props.unavailable(item)?.delete,
  remove({ item, from }) {
    showFolder(from)
    void remove(item)
  },
  cancel: ({ from }) => showFolder(from),
})
const isDragged = (item: Breakdown | FolderPath) => {
  const held = dragged.value?.item.item
  return !!held && (isFolder(held) ? isFolder(item) && samePath(held, item) : held === item)
}
watch(() => {
  if (!dragged.value) return false
  const { item, from } = dragged.value.item
  return !exists(item) || (isFolder(item) ? saving(item) : props.unavailable(item)?.move || !samePath(item.folder ?? [], from))
}, stop => { if (stop) cancel() })
</script>

<template>
  <section ref="root" class="local library">
    <div class="heading">
      <h2 ref="heading" tabindex="-1"><FontAwesomeIcon :icon="faLaptop" /> On this browser</h2>
      <LocalSaveStatus class="save-state" />
      <CreateButton v-if="canStart" place="on this browser" @click="emit('create')" />
      <button v-if="!searching" class="quiet icon-only new-folder" title="New folder" aria-label="New folder" @click="creating = !creating">
        <FontAwesomeIcon :icon="faFolderPlus" />
      </button>
    </div>
    <MoveBar v-if="moving" :name="moving.name" :allowed="!samePath(moving.from, openFolder)" @move="move" @cancel="moving = undefined" />
    <template v-if="!searching">
      <FolderTrail v-if="openFolder.length || moving" label="Local folders" :parts="trail" @open="open(openFolder.slice(0, $event))" />
      <FolderForm v-if="creating" :problem="nameProblem" @edited="nameProblem = ''" @create="create" @cancel="creating = false" />
    </template>
    <p v-if="moving && !folders.length && samePath(moving.from, openFolder)" class="muted">
      {{ openFolder.length ? 'Go up a level or create a new folder.' : 'Create a new folder to move this item into.' }}
    </p>
    <ul v-if="!searching && (folders.length || parent)" class="folders">
      <FolderTile v-if="parent" key="up" up :name="parent.at(-1) ?? 'On this browser'" :data-place="place(parent)" @open="open(parent)" />
      <FolderTile v-for="path in folders" :key="place(path)" :name="path.at(-1)!" :data-drag="place(path)" :data-place="place(path)"
        :class="{ 'being-dragged': isDragged(path) }" :disabled="!!moving && isFolder(moving.item) && samePath(moving.item, path)" @open="open(path)">
        <ItemMenu v-if="!moving" :name="path.at(-1)!" :busy="saving(path)"
          :note="saving(path) ? 'A Breakdown in it is being saved to Google Drive.' : undefined" @move="start(moveOf(path))" @delete="remove(path)" />
      </FolderTile>
    </ul>
    <template v-if="!moving">
      <div v-if="searching && !shown.length && state.breakdowns.length" class="empty-state">No Breakdowns match “{{ search }}”.</div>
      <div v-else-if="!state.breakdowns.length && !openFolder.length" class="empty-state">
        No Local Breakdowns yet. Create one or import a JSON file from Backup.
      </div>
      <div v-else-if="!shown.length && !folders.length" class="empty-state">Nothing in “{{ openFolder.at(-1) }}” yet.</div>
      <ul class="grid">
        <BreakdownCard v-for="breakdown in shown" :key="breakdown.id" :breakdown="breakdown" :data-drag="breakdown.id" :class="{ 'being-dragged': isDragged(breakdown) }"
          :folder="searching && breakdown.folder ? pathLabel(breakdown.folder) : undefined"
          :waiting="waitingVersion(breakdown) && 'Two versions. Open it to choose one.'"
          :to="{ name: 'breakdown', params: { id: routeKey(breakdown) } }">
          <BreakdownMenu place="browser" :name="breakdownTitle(breakdown.title)"
            :unavailable="unavailable(breakdown)" @choose="act($event, breakdown)" />
        </BreakdownCard>
      </ul>
    </template>
    <DragPreview ref="dragPreview" :name="dragged?.name" :point="point" :bin="bin" :over-bin="overBin" />
  </section>
</template>

<style scoped>
.local { min-width: 0; overflow-wrap: anywhere; }
.heading { display: flex; flex-wrap: wrap; align-items: center; gap: 0 10px; }
/* On a line of its own, so that nothing moves when it changes. */
.save-state { order: 1; flex-basis: 100%; margin-bottom: 8px; }
h2 { font-size: 18px; outline: none; }
h2 svg { color: var(--accent); margin-right: 4px; font-size: .9em; }
.new-folder { margin-left: auto; }
.grid, .folders { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 16px; }
.folders { margin-bottom: 14px; gap: 8px; }
.empty-state { margin-bottom: 16px; }
</style>
