<script setup lang="ts">
import { computed, nextTick, reactive, ref } from 'vue'
import type { Pattern } from '../lib/types'
import { formatTime, parseTime } from '../lib/time'
import AutoTextarea from './AutoTextarea.vue'
import DropMenu from './DropMenu.vue'

type FieldKey = 'notes' | 'leaders' | 'followers'

const props = defineProps<{
  pattern: Pattern
  index: number
  total: number
  hasVideo: boolean
  looping: boolean
}>()
const emit = defineEmits<{
  move: [delta: number]
  insertBelow: []
  duplicate: []
  remove: []
  saveToLibrary: []
  markTime: []
  seek: []
  loop: []
}>()

/* Blank fields stay out of the way until requested (mockup behaviour). */
const opened = reactive<Record<FieldKey, boolean>>({ notes: false, leaders: false, followers: false })
const inputs = reactive<Partial<Record<FieldKey, InstanceType<typeof AutoTextarea>>>>({})
const visible = (key: FieldKey) => opened[key] || Boolean(props.pattern[key].trim())

async function reveal(key: FieldKey) {
  opened[key] = true
  await nextTick()
  inputs[key]?.focus()
}
function collapseIfEmpty(key: FieldKey) {
  if (!props.pattern[key].trim()) {
    props.pattern[key] = ''
    opened[key] = false
  }
}

const fields: { key: FieldKey; label: string; placeholder: string; add: string }[] = [
  { key: 'notes', label: 'Pattern notes', placeholder: 'Add shared details…', add: '+ Notes' },
  { key: 'leaders', label: 'Leaders', placeholder: 'Add leader remarks…', add: '+ Leader remarks' },
  { key: 'followers', label: 'Followers', placeholder: 'Add follower remarks…', add: '+ Follower remarks' },
]
const roleCount = computed(() => Number(visible('leaders')) + Number(visible('followers')))
const hiddenFields = computed(() => fields.filter(f => !visible(f.key)))

/* Timestamp editing */
const editingTime = ref(false)
const timeDraft = ref('')
const timeInput = ref<HTMLInputElement>()
async function editTime() {
  timeDraft.value = props.pattern.timestamp != null ? formatTime(props.pattern.timestamp) : ''
  editingTime.value = true
  await nextTick()
  timeInput.value?.select()
}
function commitTime() {
  if (!editingTime.value) return
  editingTime.value = false
  const text = timeDraft.value.trim()
  if (!text) props.pattern.timestamp = null
  else {
    const parsed = parseTime(text)
    if (parsed != null) props.pattern.timestamp = parsed
  }
}

const titleInput = ref<HTMLInputElement>()
defineExpose({
  focusTitle(select = false) {
    titleInput.value?.focus({ preventScroll: true })
    if (select) titleInput.value?.select()
  },
})
</script>

<template>
  <article class="pattern panel" :class="{ looping }" :data-pattern-id="pattern.id">
    <div class="pattern-heading">
      <span class="drag-handle" title="Drag to reorder" aria-hidden="true">⠿</span>
      <span class="num">{{ index + 1 }}</span>
      <input
        ref="titleInput"
        v-model="pattern.title"
        class="title"
        type="text"
        :aria-label="`Pattern ${index + 1} name`"
        placeholder="Pattern name"
      />
      <input
        v-if="editingTime"
        ref="timeInput"
        v-model="timeDraft"
        class="time-input"
        type="text"
        placeholder="m:ss"
        aria-label="Video time (m:ss). Leave empty to clear."
        @keydown.enter.prevent="commitTime"
        @keydown.esc.prevent="editingTime = false"
        @blur="commitTime"
      />
      <button
        v-else-if="pattern.timestamp != null"
        type="button"
        class="time-chip"
        :disabled="!hasVideo"
        :title="hasVideo ? 'Jump to this moment in the video' : 'Open the video to jump here'"
        @click="emit('seek')"
      >
        ▶ {{ formatTime(pattern.timestamp) }}
      </button>
      <DropMenu compact title="Pattern actions">
        <template #label>⋯</template>
        <button type="button" :disabled="index === 0" @click="emit('move', -1)">↑ Move up</button>
        <button type="button" :disabled="index === total - 1" @click="emit('move', 1)">↓ Move down</button>
        <button type="button" @click="emit('insertBelow')">+ Insert blank below</button>
        <button type="button" @click="emit('duplicate')">Duplicate pattern</button>
        <button type="button" @click="emit('saveToLibrary')">Save to library</button>
        <div class="menu-divider" />
        <div class="menu-label">Video time</div>
        <button type="button" :disabled="!hasVideo" @click="emit('markTime')">⏱ Set to current video time</button>
        <button type="button" @click="editTime">Type a time…</button>
        <button type="button" :disabled="!hasVideo || pattern.timestamp == null" @click="emit('loop')">🔁 Loop this pattern</button>
        <button type="button" :disabled="pattern.timestamp == null" @click="pattern.timestamp = null">Clear time</button>
        <div class="menu-divider" />
        <button type="button" class="danger" @click="emit('remove')">Delete pattern</button>
      </DropMenu>
    </div>

    <div class="pattern-body">
      <div v-if="visible('notes')">
        <label class="field" :for="`notes-${pattern.id}`">Pattern notes</label>
        <AutoTextarea
          :id="`notes-${pattern.id}`"
          :ref="el => (inputs.notes = el as InstanceType<typeof AutoTextarea>)"
          v-model="pattern.notes"
          :min-height="70"
          placeholder="Add shared details…"
          @blur="collapseIfEmpty('notes')"
        />
      </div>
      <div v-if="roleCount" class="roles" :class="{ two: roleCount === 2, spaced: visible('notes') }">
        <template v-for="f in fields.slice(1)" :key="f.key">
          <div v-if="visible(f.key)" class="role">
            <label class="field" :for="`${f.key}-${pattern.id}`">{{ f.label }}</label>
            <AutoTextarea
              :id="`${f.key}-${pattern.id}`"
              :ref="el => (inputs[f.key] = el as InstanceType<typeof AutoTextarea>)"
              v-model="pattern[f.key]"
              :min-height="85"
              :placeholder="f.placeholder"
              @blur="collapseIfEmpty(f.key)"
            />
          </div>
        </template>
      </div>
      <div
        v-if="hiddenFields.length || (hasVideo && pattern.timestamp == null)"
        class="optional-actions"
        :class="{ 'no-fields': hiddenFields.length === fields.length }"
      >
        <button v-for="f in hiddenFields" :key="f.key" type="button" class="dashed small" @click="reveal(f.key)">
          {{ f.add }}
        </button>
        <button v-if="hasVideo && pattern.timestamp == null" type="button" class="dashed small" @click="emit('markTime')">
          ⏱ Mark video time
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
.pattern { padding: 18px; position: relative; scroll-margin-top: 150px; transition: box-shadow 0.12s; }
.pattern.looping { box-shadow: 0 0 0 2px var(--focus); }
.pattern-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 13px; }
.drag-handle {
  display: grid;
  place-items: center;
  align-self: stretch;
  width: 24px;
  flex: 0 0 24px;
  color: #86928a;
  cursor: grab;
  font-size: 23px;
  line-height: 1;
  user-select: none;
  border-radius: 6px;
  touch-action: none;
}
.drag-handle:hover { background: #eff3ef; color: var(--accent); }
.drag-handle:active { cursor: grabbing; }
.num {
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  background: var(--accent-soft);
  color: var(--accent);
  border-radius: 8px;
  display: grid;
  place-items: center;
  font-weight: 700;
  font-size: 14px;
}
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
.time-chip {
  flex: 0 0 auto;
  font-size: 13px;
  padding: 4px 9px;
  border-radius: 999px;
  background: var(--accent-soft);
  border-color: transparent;
  color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.time-chip:disabled { opacity: 0.75; }
.time-input { width: 80px; font-size: 14px; padding: 4px 8px !important; }
.roles { display: grid; grid-template-columns: 1fr; gap: 11px; }
.roles.two { grid-template-columns: 1fr 1fr; }
.roles.spaced { margin-top: 14px; }
.role { min-width: 0; }
.optional-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.optional-actions.no-fields { margin-top: 0; }

@media (max-width: 600px) {
  .pattern { padding: 14px; }
  .pattern-heading { gap: 5px; }
  input.title { font-size: 17px; }
  .drag-handle { width: 19px; flex-basis: 19px; }
  .num { width: 26px; height: 26px; flex-basis: 26px; }
  .roles.two { grid-template-columns: 1fr; }
}
</style>

<style>
/* Compact view, toggled on the parent list (unscoped on purpose). */
.cards.compact .pattern { padding: 10px 12px; }
.cards.compact .pattern-heading { margin: 0; }
.cards.compact .pattern-body { display: none; }
.cards.compact input.title { font-size: 16px; }
.cards .sortable-ghost { opacity: 0.4; }
.cards .sortable-chosen { box-shadow: 0 8px 24px #25312e25; }
</style>
