<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef } from 'vue'
import type { Breakdown } from '../lib/breakdown/types'
import { slugify } from '../lib/breakdown/slug'
import { setSlug, slugInUse } from '../composables/localUrls'
import { tell } from '../composables/messages'
import AppDialog from './AppDialog.vue'
import FieldProblem from './FieldProblem.vue'

/** Edit a Breakdown's URL. Refuses an empty one or one another Breakdown already uses. */
const props = defineProps<{ breakdown: Breakdown }>()

const open = ref(false)
const input = useTemplateRef('input')
const draft = ref('')

const slug = computed(() => slugify(draft.value))
const error = computed(() => {
  if (!slug.value) return 'Use at least one letter or digit.'
  if (slugInUse(slug.value, props.breakdown)) return 'Another Breakdown already uses this URL.'
  return ''
})
const unchanged = computed(() => slug.value === props.breakdown.slug)
const preview = computed(() => `${location.origin}${location.pathname}#/breakdown/${slug.value || '…'}`)

async function show() {
  draft.value = props.breakdown.slug ?? slugify(props.breakdown.title)
  open.value = true
  await nextTick()
  input.value?.select()
}
function fromTitle() {
  draft.value = slugify(props.breakdown.title)
  input.value?.focus()
}
function save() {
  if (error.value) return
  if (!unchanged.value) {
    setSlug(props.breakdown, slug.value)
    tell('URL updated')
  }
  open.value = false
}
defineExpose({ show })
</script>

<template>
  <AppDialog v-if="open" class="slug-dialog" aria-labelledby="slug-heading" @close="open = false">
    <form @submit.prevent="save">
      <h2 id="slug-heading">Breakdown URL</h2>
      <p class="muted intro">
        Made from the title when the Breakdown is first named, and kept when the title changes. Spaces
        become underscores; other characters that can’t go in a URL are dropped.
      </p>
      <label class="field" for="slug-input">URL name</label>
      <div class="row">
        <input
          id="slug-input"
          ref="input"
          v-model="draft"
          type="text"
          autocomplete="off"
          spellcheck="false"
          :aria-invalid="Boolean(error)"
          aria-describedby="slug-preview slug-error"
        />
        <button type="button" class="small" title="Make it from the current title" @click="fromTitle">From title</button>
      </div>
      <p id="slug-preview" class="preview">{{ preview }}</p>
      <FieldProblem id="slug-error" :text="error" />
      <div class="dialog-actions">
        <button type="button" @click="open = false">Cancel</button>
        <button type="submit" class="primary" :disabled="Boolean(error)">Save</button>
      </div>
    </form>
  </AppDialog>
</template>

<style scoped>
.slug-dialog { width: min(560px, calc(100vw - 32px)); }
.row { display: flex; gap: 8px; }
.row input { flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.preview { margin: 8px 0 0; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
</style>
