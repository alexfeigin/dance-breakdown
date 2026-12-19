<script setup lang="ts">
import { computed, ref } from 'vue'
import type { LibraryEntry } from '../lib/types'
import { addLibraryEntry, state } from '../composables/store'
import { seedLibrary } from '../lib/seed'
import { flash } from '../composables/flash'
import AutoTextarea from '../components/AutoTextarea.vue'

const search = ref('')
const draft = ref('')
const entries = computed(() => {
  const q = search.value.trim().toLowerCase()
  return state.library.filter(e => !q || e.name.toLowerCase().includes(q) || e.notes.toLowerCase().includes(q))
})
const usage = computed(() => {
  const counts = new Map<string, number>()
  state.plans.forEach(plan =>
    plan.patterns.forEach(p => {
      const key = p.title.trim().toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }),
  )
  return counts
})

function add() {
  const existing = state.library.some(e => e.name.trim().toLowerCase() === draft.value.trim().toLowerCase())
  const entry = addLibraryEntry(draft.value)
  if (entry) flash(existing ? `“${entry.name}” is already in the library` : `Added “${entry.name}”`)
  draft.value = ''
}
function remove(entry: LibraryEntry) {
  state.library.splice(state.library.indexOf(entry), 1)
  flash(`Removed “${entry.name}”`)
}
function restoreDefaults() {
  const before = state.library.length
  seedLibrary().forEach(e => addLibraryEntry(e.name, e.notes))
  const added = state.library.length - before
  flash(added ? `Added ${added} common patterns` : 'All common patterns are already here')
}
</script>

<template>
  <div class="page narrow">
    <div class="toolbar">
      <div>
        <h1>Pattern library</h1>
        <p class="muted sub">
          Reusable patterns for the “+ Add pattern” menu. Notes saved here are copied into a plan when you add the pattern.
        </p>
      </div>
      <button type="button" @click="restoreDefaults">Add common WCS patterns</button>
    </div>

    <div class="controls">
      <form class="add" @submit.prevent="add">
        <input v-model="draft" type="text" placeholder="New pattern name, e.g. Starter step" aria-label="New pattern name" />
        <button type="submit" class="primary" :disabled="!draft.trim()">Add</button>
      </form>
      <input v-model="search" type="search" placeholder="Filter…" aria-label="Filter library" />
    </div>

    <div v-if="!entries.length" class="empty-state">
      {{ state.library.length ? 'No patterns match your filter.' : 'Your library is empty.' }}
    </div>
    <ul class="list">
      <li v-for="entry in entries" :key="entry.id" class="entry panel">
        <div class="row">
          <input v-model="entry.name" class="name" type="text" aria-label="Pattern name" />
          <span v-if="usage.get(entry.name.trim().toLowerCase())" class="badge" title="Times used across your plans">
            used {{ usage.get(entry.name.trim().toLowerCase()) }}×
          </span>
          <button type="button" class="small ghost danger-text" :aria-label="`Remove ${entry.name}`" @click="remove(entry)">
            Remove
          </button>
        </div>
        <AutoTextarea v-model="entry.notes" :min-height="40" tidy placeholder="Default notes (optional)…" aria-label="Default notes" />
      </li>
    </ul>
  </div>
</template>

<style scoped>
.narrow { max-width: 820px; }
.toolbar { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; margin-bottom: 18px; }
h1 { margin: 0; font-size: clamp(22px, 3vw, 30px); letter-spacing: -0.03em; }
.sub { margin: 2px 0 0; font-size: 14px; max-width: 520px; }
.controls { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 14px; }
.add { display: flex; gap: 8px; flex: 1 1 320px; }
.add input { flex: 1; min-width: 0; }
.controls > input { flex: 0 1 200px; }
.list { list-style: none; padding: 0; margin: 0; display: grid; gap: 10px; }
.entry { padding: 12px 14px; display: grid; gap: 8px; }
.row { display: flex; align-items: center; gap: 8px; }
.name { flex: 1; min-width: 0; font-weight: 650; font-size: 16px; border-color: transparent !important; background: transparent !important; padding-left: 4px !important; }
.name:hover { border-color: var(--line) !important; }
.badge { font-size: 12px; color: var(--accent); background: var(--accent-soft); border-radius: 999px; padding: 2px 8px; white-space: nowrap; }
.entry textarea { font-size: 14px; }
</style>
