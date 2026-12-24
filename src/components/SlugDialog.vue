<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import type { Breakdown } from '../lib/types'
import { slugify } from '../lib/slug'
import { setSlug, slugInUse } from '../composables/store'
import { flash } from '../composables/flash'

/** Edit a breakdown's URL. Refuses an empty one or one another breakdown already uses. */
const props = defineProps<{ breakdown: Breakdown }>()

const dialog = ref<HTMLDialogElement>()
const input = ref<HTMLInputElement>()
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
  dialog.value?.showModal()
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
    flash('URL updated')
  }
  dialog.value?.close()
}
defineExpose({ show })
</script>

<template>
  <dialog ref="dialog" class="slug-dialog" aria-labelledby="slug-heading">
    <form @submit.prevent="save">
      <h2 id="slug-heading">Breakdown URL</h2>
      <p class="muted intro">
        Made from the title when the Breakdown is first named, and kept when the title changes. Spaces
        become underscores; other characters that can’t go in a URL are dropped.
      </p>
      <label class="field-label" for="slug-input">URL name</label>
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
      <p id="slug-error" class="error" role="alert">{{ error }}</p>
      <div class="dialog-actions">
        <button type="button" @click="dialog?.close()">Cancel</button>
        <button type="submit" class="primary" :disabled="Boolean(error)">Save</button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.slug-dialog { width: min(560px, calc(100vw - 32px)); }
.intro { margin: 0 0 14px; font-size: 14px; }
.field-label { display: block; font-size: 13px; font-weight: 650; margin-bottom: 4px; }
.row { display: flex; gap: 8px; }
.row input { flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 14px; }
.row input[aria-invalid='true'] { border-color: var(--danger); }
.preview { margin: 8px 0 0; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
.error { margin: 4px 0 0; min-height: 1.4em; font-size: 13px; color: var(--danger); font-weight: 600; }
</style>
