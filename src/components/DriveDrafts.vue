<script setup lang="ts">
import type { newDrafts } from '../lib/drive/driveDraft'
import { breakdownTitle } from '../lib/wording'

/** Breakdowns with input that Drive never got, or didn't confirm. They have no tile. */
defineProps<{ drafts: ReturnType<typeof newDrafts>; disabled: boolean }>()
const emit = defineEmits<{ open: [id: string]; discard: [id: string] }>()
</script>

<template>
  <ul class="unfinished">
    <li v-for="draft in drafts" :key="draft.doc.id" class="panel">
      <span><strong>{{ breakdownTitle(draft.title) }}</strong> <span class="muted">{{ draft.doc.hashes.length ? 'Not confirmed in Drive' : 'Not in Drive yet' }}</span></span>
      <button class="small" :disabled="disabled" :aria-label="'Open ' + breakdownTitle(draft.title)" @click="emit('open', draft.doc.id)">Open</button>
      <button class="small quiet" :disabled="disabled" :aria-label="'Discard ' + breakdownTitle(draft.title)" @click="emit('discard', draft.doc.id)">Discard</button>
    </li>
  </ul>
</template>

<style scoped>
.unfinished { list-style: none; padding: 0; margin: 0 0 14px; display: grid; gap: 8px; }
.unfinished li { display: flex; align-items: center; gap: 8px; padding: 8px 12px; font-size: 14px; }
.unfinished li > span { flex: 1; min-width: 0; }
.unfinished .muted { display: inline-block; }
</style>
