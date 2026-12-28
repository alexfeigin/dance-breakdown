<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faLinkSlash, faUpload, faXmark } from '@fortawesome/free-solid-svg-icons'
import AppDialog from './AppDialog.vue'

/** The one way to choose a Breakdown's Video. `file` and `hint` say what happens to a file from this device. Other places to choose from go in the slots. */
defineProps<{ replacing: boolean; file: string; hint: string }>()
const emit = defineEmits<{ cancel: []; open: [file: File]; detach: [] }>()

function open(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file) emit('open', file)
}
</script>

<template>
  <AppDialog aria-labelledby="video-title" @close="emit('cancel')">
    <header>
      <h2 id="video-title">{{ replacing ? 'Change Video' : 'Add Video' }}</h2>
      <button class="quiet icon-only" aria-label="Close" @click="emit('cancel')"><FontAwesomeIcon :icon="faXmark" /></button>
    </header>
    <p>Choose a Video for this Breakdown. Your Cuts and notes will stay in place.</p>
    <div class="sources">
      <label class="btn">
        <FontAwesomeIcon :icon="faUpload" />
        <span>{{ file }}<small>{{ hint }}</small></span>
        <input class="visually-hidden" type="file" accept="video/*,.mov,.mp4,.webm,.m4v" @change="open" />
      </label>
      <slot name="sources" />
    </div>
    <slot />
    <button v-if="replacing" class="quiet danger-text detach" @click="emit('detach')">
      <FontAwesomeIcon :icon="faLinkSlash" /> Detach Video
    </button>
  </AppDialog>
</template>

<style scoped>
dialog { width: min(550px, 94vw); }
.sources { display: flex; gap: 10px; }
.sources > :deep(*), .sources > * { text-align: left; justify-content: start; flex: 1; gap: 12px; padding: 14px; white-space: normal; }
.sources :deep(svg) { color: var(--accent); font-size: 20px; }
.sources :deep(small) { display: block; font-weight: 400; color: var(--muted); font-size: 12px; }
.detach { margin: 14px 0 0 -13px; }
@media (max-width: 460px) {
  .sources > :deep(*), .sources > * { flex-direction: column; text-align: center; gap: 6px; padding: 12px 5px; }
}
</style>
