<script setup lang="ts">
import { computed, ref } from 'vue'
import type { Move } from '../lib/breakdown/types'
import { addMove } from '../composables/moveLibrary'
import { state } from '../composables/localState'
import { seedLibrary } from '../lib/breakdown/seed'
import { tell } from '../composables/messages'
import { count } from '../lib/wording'
import LocalSaveStatus from '../components/LocalSaveStatus.vue'
import AutoTextarea from '../components/AutoTextarea.vue'

const search = ref('')
const draft = ref('')
const entries = computed(() => {
  const q = search.value.trim().toLowerCase()
  return state.library.filter(e => !q || e.name.toLowerCase().includes(q))
})
const usage = computed(() => {
  const counts = new Map<string, number>()
  state.breakdowns.forEach(breakdown =>
    breakdown.patterns.forEach(p => {
      const key = p.title.trim().toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }),
  )
  return counts
})

function add() {
  const existing = state.library.some(e => e.name.trim().toLowerCase() === draft.value.trim().toLowerCase())
  const entry = addMove(draft.value)
  if (entry) tell(existing ? `“${entry.name}” is already in your Move Library` : `Added “${entry.name}”`)
  draft.value = ''
}
const oneLine = (text: string) => text.replace(/\s*\n\s*/g, ' ')
/** Also corrects the field itself: when the name ends up unchanged, Vue leaves its text alone. */
function keepOneLine(event: Event) {
  const area = event.target as HTMLTextAreaElement
  if ((event as InputEvent).isComposing || !area.value.includes('\n')) return
  const caret = oneLine(area.value.slice(0, area.selectionStart)).length
  area.value = oneLine(area.value)
  area.setSelectionRange(caret, caret)
  area.dispatchEvent(new Event('input')) // so its height follows
}
/** Enter leaves the field, except when it confirms an input method's text (Safari reports that as key code 229). */
function onEnter(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  ;(event.target as HTMLElement).blur()
}
function remove(entry: Move) {
  state.library.splice(state.library.indexOf(entry), 1)
  tell(`Removed “${entry.name}”`)
}
function restoreDefaults() {
  const before = state.library.length
  seedLibrary().forEach(e => addMove(e.name))
  const added = state.library.length - before
  tell(added ? `Added ${count(added, 'common move')}` : 'All common moves are already here')
}
</script>

<template>
  <div class="page narrow">
    <div class="toolbar">
      <div>
        <h1>Move Library</h1>
        <p class="muted sub">
          Reusable moves for the “+ Add Segment” menu.
        </p>
        <LocalSaveStatus />
      </div>
      <button type="button" @click="restoreDefaults">Add common WCS moves</button>
    </div>

    <div class="controls">
      <form class="add" @submit.prevent="add">
        <input v-model="draft" type="text" placeholder="New move name, e.g. Starter step" aria-label="New move name" />
        <button type="submit" class="primary" :disabled="!draft.trim()">Add</button>
      </form>
      <input v-if="state.library.length || search" v-model="search" type="search" placeholder="Filter moves…" aria-label="Filter Move Library" />
    </div>

    <div v-if="!entries.length" class="empty-state">
      {{ state.library.length ? 'No moves match your filter.' : 'No moves yet. Add your own above, or start with the common WCS moves.' }}
    </div>
    <ul class="list">
      <li v-for="entry in entries" :key="entry.id" class="entry panel">
        <div class="row">
          <!-- A long name wraps. It stays one line of text, so Enter leaves the field and pasted line breaks become spaces. -->
          <AutoTextarea :model-value="entry.name" class="name" rows="1" :min-height="0" aria-label="Move name"
            @update:model-value="entry.name = oneLine($event)" @input="keepOneLine" @keydown.enter="onEnter" />
          <span v-if="usage.get(entry.name.trim().toLowerCase())" class="badge" title="Times used across your Breakdowns">
            used {{ usage.get(entry.name.trim().toLowerCase()) }}×
          </span>
          <button type="button" class="small quiet danger-text" :aria-label="`Remove ${entry.name}`" @click="remove(entry)">
            Remove
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.narrow { max-width: 820px; }
.sub { margin: 2px 0 0; font-size: 14px; max-width: 520px; }
.controls { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.add { display: flex; gap: 8px; flex: 1 1 320px; }
.add input { flex: 1; min-width: 0; }
.controls > input { flex: 0 1 200px; }
.list { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
.entry { padding: 6px 8px 6px 12px; }
.row { display: flex; align-items: center; gap: 8px; }
.name { flex: 1; min-width: 0; font-weight: 650; font-size: 16px; border-color: transparent !important; background: transparent !important; padding: 4px !important; resize: none; overflow: hidden; line-height: 1.35; }
.name:hover { border-color: var(--line) !important; }
@media (max-width: 600px) {
  .controls > input { flex-basis: 100%; }
}
.badge { font-size: 12px; color: var(--accent); background: var(--accent-soft); border-radius: 999px; padding: 2px 8px; white-space: nowrap; }
</style>
