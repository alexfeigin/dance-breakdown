<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCloud, faUpload, faLinkSlash, faXmark } from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import type { VideoChoice } from '../lib/driveLibrary'
import DriveLibrary from './DriveLibrary.vue'

defineProps<{ workspace: Workspace; replacing: boolean }>()
const emit = defineEmits<{ cancel: []; choose: [choice: VideoChoice | 'picker'] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())

function upload(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file) emit('choose', file)
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="video-title" @cancel.prevent="emit('cancel')" @keydown.stop>
    <header>
      <h2 id="video-title">{{ replacing ? 'Change video' : 'Add video' }}</h2>
      <button class="quiet icon-only" aria-label="Close" @click="emit('cancel')"><FontAwesomeIcon :icon="faXmark" /></button>
    </header>
    <p>Choose a video for this Breakdown. Your Cuts and notes will stay in place.</p>
    <div class="sources">
      <label class="btn">
        <FontAwesomeIcon :icon="faUpload" />
        <span>Upload video<small>From this device</small></span>
        <input class="visually-hidden" type="file" accept="video/*" @change="upload" />
      </label>
      <button @click="emit('choose', 'picker')">
        <FontAwesomeIcon :icon="faCloud" />
        <span>Browse Drive<small>Including shared files</small></span>
      </button>
    </div>
    <DriveLibrary :workspace="workspace" selecting @select="emit('choose', $event)" />
    <button v-if="replacing" class="quiet danger-text detach" @click="emit('choose', null)">
      <FontAwesomeIcon :icon="faLinkSlash" /> Detach video
    </button>
  </dialog>
</template>

<style scoped>
dialog { width: min(550px, 94vw); }
.sources { display: flex; gap: 10px; }
.sources > * { text-align: left; justify-content: start; flex: 1; gap: 12px; padding: 14px; white-space: normal; }
.sources svg { color: var(--accent); font-size: 20px; }
small { display: block; font-weight: 400; color: var(--muted); font-size: 12px; }
.detach { margin: 14px 0 0 -13px; }
@media (max-width: 460px) {
  .sources > * { flex-direction: column; text-align: center; gap: 6px; padding: 12px 5px; }
}
</style>
