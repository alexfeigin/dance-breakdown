<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { LibraryEntry } from '../lib/types'
import { addLibraryEntry, state } from '../composables/store'
import { flash } from '../composables/flash'

/**
 * Pattern name field with a dropdown of library patterns. Picking one fills
 * the name; a name typed by hand is added to the library when the field loses
 * focus, so plan patterns and the library stay in step.
 */
const model = defineModel<string>({ required: true })
defineProps<{ label: string }>()
const emit = defineEmits<{ pick: [entry: LibraryEntry] }>()

/** Names that are placeholders, not real patterns, and never go into the library. */
const PLACEHOLDERS = new Set(['new pattern', 'untitled pattern'])
const norm = (s: string) => s.trim().toLowerCase()

const input = ref<HTMLInputElement>()
const open = ref(false)
const active = ref(-1)
const listId = `title-list-${Math.random().toString(36).slice(2, 9)}`
let valueAtFocus = ''
/** Until the user types, show the whole library rather than filtering by the current name. */
const typed = ref(false)

const matches = computed(() => {
  const q = typed.value ? norm(model.value) : ''
  return state.library.filter(e => !q || norm(e.name).includes(q)).slice(0, 50)
})
const isNew = computed(() => {
  const name = norm(model.value)
  return Boolean(name) && !PLACEHOLDERS.has(name) && !state.library.some(e => norm(e.name) === name)
})

function onFocus() {
  valueAtFocus = model.value
  typed.value = false
  active.value = -1
  open.value = true
}
function onInput() {
  typed.value = true
  active.value = -1
  open.value = true
}
function pick(entry: LibraryEntry) {
  model.value = entry.name
  emit('pick', entry)
  open.value = false
  typed.value = false
}
function onKeydown(event: KeyboardEvent) {
  const count = matches.value.length
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    open.value = true
    if (count) active.value = (active.value + 1) % count
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    if (count) active.value = (active.value - 1 + count) % count
  } else if (event.key === 'Enter') {
    event.preventDefault()
    const entry = matches.value[active.value]
    if (open.value && entry) pick(entry)
    else input.value?.blur()
  } else if (event.key === 'Escape' && open.value) {
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  } else if (event.key === 'Tab') {
    open.value = false
  }
}
function onBlur() {
  open.value = false
  if (model.value !== valueAtFocus && isNew.value) {
    const entry = addLibraryEntry(model.value)
    if (entry) flash(`Added “${entry.name}” to your library`)
  }
}

defineExpose({
  focus(select = false) {
    input.value?.focus({ preventScroll: true })
    if (select) nextTick(() => input.value?.select())
  },
})
</script>

<template>
  <div class="title-combo">
    <input
      ref="input"
      v-model="model"
      class="title"
      type="text"
      role="combobox"
      autocomplete="off"
      :aria-label="label"
      :aria-expanded="open"
      :aria-controls="listId"
      :aria-activedescendant="active >= 0 ? `${listId}-${active}` : undefined"
      placeholder="Pattern name"
      @focus="onFocus"
      @input="onInput"
      @keydown="onKeydown"
      @blur="onBlur"
    />
    <div v-if="open && (matches.length || isNew)" class="dropdown" @mousedown.prevent>
      <ul v-if="matches.length" :id="listId" role="listbox" :aria-label="`${label} suggestions`">
        <li
          v-for="(entry, i) in matches"
          :id="`${listId}-${i}`"
          :key="entry.id"
          role="option"
          :aria-selected="i === active"
          :class="{ active: i === active, current: norm(entry.name) === norm(model) }"
          @click="pick(entry)"
          @mousemove="active = i"
        >
          <span class="name">{{ entry.name }}</span>
          <span v-if="entry.notes" class="notes">{{ entry.notes }}</span>
        </li>
      </ul>
      <p v-if="isNew" class="hint">
        “{{ model.trim() }}” isn’t in your library yet. It will be added when you leave the field.
      </p>
    </div>
  </div>
</template>

<style scoped>
.title-combo { position: relative; flex: 1; min-width: 0; display: flex; }
input.title {
  font-size: 20px;
  font-weight: 700;
  border: 0;
  background: transparent;
  letter-spacing: -0.02em;
  padding: 3px 5px;
  min-width: 0;
  width: 0;
  flex: 1;
  border-radius: 6px;
}
.dropdown {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(100% + 4px);
  z-index: 35;
  max-width: 420px;
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 10px;
  box-shadow: 0 10px 30px #25312e20;
  padding: 5px;
}
ul { list-style: none; margin: 0; padding: 0; max-height: 280px; overflow-y: auto; }
li { padding: 7px 10px; border-radius: 6px; cursor: pointer; display: grid; gap: 1px; }
li.active { background: var(--hover); }
li.current .name { color: var(--accent); }
li.current .name::after { content: ' ✓'; }
.name { font-size: 14px; font-weight: 600; }
.notes { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hint { margin: 4px 6px 3px; }
ul + .hint { padding-top: 6px; border-top: 1px solid var(--line); }
.hint { font-size: 12px; color: var(--muted); }
@media (max-width: 600px) {
  input.title { font-size: 17px; }
}
</style>

<style>
.cards.compact .title-combo input.title { font-size: 16px; }
</style>
