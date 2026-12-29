<script setup lang="ts">
import { computed, nextTick, reactive, ref, useTemplateRef } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowDown, faArrowUp, faBookmark, faClock, faCopy, faEllipsis, faGripVertical, faPen, faPlay, faPlus, faRepeat, faTrashCan, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import type { ReadonlySegment, Segment } from '../lib/breakdown/types'
import { formatTime, parseTime } from '../lib/video/time'
import FieldProblem from './FieldProblem.vue'
import AutoTextarea from './AutoTextarea.vue'
import DropMenu from './DropMenu.vue'
import SegmentTitleInput from './SegmentTitleInput.vue'

type FieldKey = 'notes' | 'leaders' | 'followers'

const props = defineProps<{
  segment: ReadonlySegment
  index: number
  total: number
  hasVideo: boolean
  /** This Segment is on repeat in the Video. */
  looping: boolean
}>()
const emit = defineEmits<{
  /** New values for some of its fields. */
  edit: [changes: Partial<Omit<Segment, 'id'>>]
  move: [delta: number]
  insertBelow: []
  duplicate: []
  remove: []
  saveToLibrary: []
  seek: []
  loop: []
}>()

/* Blank fields stay out of the way until requested. */
const opened = reactive<Record<FieldKey, boolean>>({ notes: false, leaders: false, followers: false })
const inputs = reactive<Partial<Record<FieldKey, InstanceType<typeof AutoTextarea>>>>({})
const visible = (key: FieldKey) => opened[key] || Boolean(props.segment[key].trim())

async function reveal(key: FieldKey) {
  opened[key] = true
  await nextTick()
  inputs[key]?.focus()
}
function collapseIfEmpty(key: FieldKey) {
  if (!props.segment[key].trim()) {
    emit('edit', { [key]: '' })
    opened[key] = false
  }
}

const fields: { key: FieldKey; label: string; placeholder: string; add: string }[] = [
  { key: 'notes', label: 'Segment notes', placeholder: 'Add shared details…', add: '+ Notes' },
  { key: 'leaders', label: 'Leaders', placeholder: 'Add leader remarks…', add: '+ Leader remarks' },
  { key: 'followers', label: 'Followers', placeholder: 'Add follower remarks…', add: '+ Follower remarks' },
]
const roleCount = computed(() => Number(visible('leaders')) + Number(visible('followers')))
const hiddenFields = computed(() => fields.filter(f => !visible(f.key)))

/* Timestamp editing */
const editingTime = ref(false)
const timeDraft = ref('')
const timeProblem = ref('')
const timeInput = useTemplateRef('timeInput')
async function editTime() {
  timeDraft.value = props.segment.timestamp != null ? formatTime(props.segment.timestamp) : ''
  timeProblem.value = ''
  editingTime.value = true
  await nextTick()
  timeInput.value?.select()
}
function commitTime() {
  if (!editingTime.value) return
  const text = timeDraft.value.trim()
  const parsed = text ? parseTime(text) : null
  if (text && parsed == null) {
    timeProblem.value = 'Type a time such as 1:15.5, or press Escape.'
    return
  }
  emit('edit', { timestamp: parsed })
  editingTime.value = false
}

const card = useTemplateRef('card')
const titleInput = useTemplateRef('titleInput')
defineExpose({
  /** Bring it into view, ready to type its name. */
  show(select = false) {
    card.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    titleInput.value?.focus(select)
  },
})
</script>

<template>
  <article ref="card" class="segment panel" :class="{ looping }">
    <div class="segment-heading">
      <span class="drag-handle" title="Drag to reorder" aria-hidden="true"><FontAwesomeIcon :icon="faGripVertical" /></span>
      <span class="num">{{ index + 1 }}</span>
      <SegmentTitleInput
        ref="titleInput"
        :model-value="segment.title"
        :label="`Segment ${index + 1} name`"
        @update:model-value="emit('edit', { title: $event })"
      />
      <input
        v-if="editingTime"
        ref="timeInput"
        v-model="timeDraft"
        class="time-input"
        type="text"
        placeholder="mm:ss.cc"
        aria-label="Video time (mm:ss.cc). Leave empty to clear."
        :aria-invalid="!!timeProblem"
        :aria-describedby="'time-problem-' + segment.id"
        @input="timeProblem = ''"
        @keydown.enter.prevent="commitTime"
        @keydown.esc.prevent="editingTime = false"
        @blur="commitTime"
      />
      <span v-else class="time-tools" :class="{ timed: segment.timestamp != null }">
        <button
          v-if="hasVideo && segment.timestamp != null"
          type="button"
          class="icon"
          :aria-pressed="looping"
          :title="looping ? 'Stop looping this Segment' : 'Loop this Segment'"
          :aria-label="looping ? 'Stop looping this Segment' : 'Loop this Segment'"
          @click="emit('loop')"
        >
          <FontAwesomeIcon :icon="faRepeat" />
        </button>
        <button
          v-if="segment.timestamp != null"
          type="button"
          class="time-chip"
          :disabled="!hasVideo"
          :title="hasVideo ? 'Play this Segment once' : 'Open the Video to play from here'"
          @click="emit('seek')"
        >
          <FontAwesomeIcon :icon="faPlay" class="play" /> {{ formatTime(segment.timestamp) }}
        </button>
        <button
          type="button"
          class="icon"
          :title="segment.timestamp != null ? 'Edit time' : 'Add a Video time'"
          :aria-label="segment.timestamp != null ? 'Edit time' : 'Add a Video time'"
          @click="editTime"
        >
          <FontAwesomeIcon :icon="segment.timestamp != null ? faPen : faClock" />
        </button>
        <button
          v-if="segment.timestamp != null"
          type="button"
          class="icon"
          title="Clear time"
          aria-label="Clear time"
          @click="emit('edit', { timestamp: null })"
        >
          <FontAwesomeIcon :icon="faXmark" />
        </button>
      </span>
      <DropMenu compact quiet title="Segment actions">
        <template #label><FontAwesomeIcon :icon="faEllipsis" /></template>
        <button type="button" :disabled="index === 0" @click="emit('move', -1)"><FontAwesomeIcon :icon="faArrowUp" fixed-width /> Move up</button>
        <button type="button" :disabled="index === total - 1" @click="emit('move', 1)"><FontAwesomeIcon :icon="faArrowDown" fixed-width /> Move down</button>
        <button type="button" @click="emit('insertBelow')"><FontAwesomeIcon :icon="faPlus" fixed-width /> Insert blank below</button>
        <button type="button" @click="emit('duplicate')"><FontAwesomeIcon :icon="faCopy" fixed-width /> Duplicate Segment</button>
        <button type="button" @click="emit('saveToLibrary')"><FontAwesomeIcon :icon="faBookmark" fixed-width /> Save to Move Library</button>
        <div class="menu-divider" />
        <button type="button" class="danger" @click="emit('remove')"><FontAwesomeIcon :icon="faTrashCan" fixed-width /> Delete Segment</button>
      </DropMenu>
    </div>
    <FieldProblem v-if="editingTime" :id="'time-problem-' + segment.id" class="time-problem" :text="timeProblem" />

    <div class="segment-body">
      <div v-if="visible('notes')">
        <label class="field" :for="`notes-${segment.id}`">Segment notes</label>
        <AutoTextarea
          :id="`notes-${segment.id}`"
          :ref="el => (inputs.notes = el as InstanceType<typeof AutoTextarea>)"
          :model-value="segment.notes"
          :min-height="70"
          tidy
          placeholder="Add shared details…"
          @update:model-value="emit('edit', { notes: $event })"
          @blur="collapseIfEmpty('notes')"
        />
      </div>
      <div v-if="roleCount" class="roles" :class="{ two: roleCount === 2, spaced: visible('notes') }">
        <template v-for="f in fields.slice(1)" :key="f.key">
          <div v-if="visible(f.key)" class="role">
            <label class="field" :for="`${f.key}-${segment.id}`">{{ f.label }}</label>
            <AutoTextarea
              :id="`${f.key}-${segment.id}`"
              :ref="el => (inputs[f.key] = el as InstanceType<typeof AutoTextarea>)"
              :model-value="segment[f.key]"
              :min-height="85"
              tidy
              :placeholder="f.placeholder"
              @update:model-value="emit('edit', { [f.key]: $event })"
              @blur="collapseIfEmpty(f.key)"
            />
          </div>
        </template>
      </div>
      <div
        v-if="hiddenFields.length"
        class="optional-actions"
        :class="{ 'no-fields': hiddenFields.length === fields.length }"
      >
        <button v-for="f in hiddenFields" :key="f.key" type="button" class="dashed small" @click="reveal(f.key)">
          {{ f.add }}
        </button>
      </div>
    </div>
  </article>
</template>

<style scoped>
.segment { padding: 18px; position: relative; scroll-margin-top: 150px; transition: box-shadow 0.12s; }
.segment.looping { box-shadow: 0 0 0 2px var(--focus); }
.segment-heading { display: flex; align-items: center; gap: 8px; margin-bottom: 13px; }
.drag-handle {
  display: grid;
  place-items: center;
  align-self: stretch;
  width: 24px;
  flex: 0 0 24px;
  color: var(--muted);
  cursor: grab;
  font-size: 16px;
  line-height: 1;
  user-select: none;
  border-radius: 6px;
  touch-action: none;
}
.drag-handle:hover { background: var(--hover); color: var(--accent); }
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
.time-tools { display: inline-flex; align-items: center; gap: 2px; flex: 0 0 auto; }
.icon {
  width: 28px;
  height: 28px;
  padding: 0;
  display: grid;
  place-items: center;
  border-color: transparent;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  line-height: 1;
  border-radius: 7px;
}
.play { font-size: 10px; margin-right: 2px; }
.icon:hover { background: var(--hover); color: var(--accent); }
.icon[aria-pressed='true'] { background: var(--accent-soft); border-color: var(--focus); }
.time-problem { padding: 0 14px 4px; text-align: right; }
.time-input { width: 92px; font-size: 14px; padding: 4px 8px !important; }
.roles { display: grid; grid-template-columns: 1fr; gap: 11px; }
.roles.two { grid-template-columns: 1fr 1fr; }
.roles.spaced { margin-top: 14px; }
.role { min-width: 0; }
.optional-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 12px; }
.optional-actions.no-fields { margin-top: 0; }

@media (max-width: 600px) {
  .segment { padding: 14px; }
  .segment-heading { gap: 5px; }
  .drag-handle { width: 19px; flex-basis: 19px; }
  .num { width: 26px; height: 26px; flex-basis: 26px; }
  /* The time controls take their own line under the name, lined up with it. */
  .segment-heading { flex-wrap: wrap; }
  .time-tools.timed { order: 1; flex-basis: 100%; padding-left: 55px; }
  .time-input { order: 1; margin-left: 55px; margin-right: calc(100% - 147px); }
  .roles.two { grid-template-columns: 1fr; }
}
</style>

<style>
/* Compact view, toggled on the parent list (unscoped on purpose). */
.cards.compact .segment { padding: 10px 12px; }
.cards.compact .segment-heading { margin: 0; }
.cards.compact .segment-body { display: none; }
.cards .sortable-ghost { opacity: 0.4; }
.cards .sortable-chosen { box-shadow: 0 8px 24px #25312e25; }
</style>
