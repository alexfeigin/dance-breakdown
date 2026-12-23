<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCloud, faUpload, faLinkSlash, faXmark } from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import type { DriveReference, YouTubeVideo } from '../lib/types'
import { canonicalYouTubeUrl, parseYouTube } from '../lib/youtube'
import DriveLibrary from './DriveLibrary.vue'

defineProps<{ workspace: Workspace; replacing: boolean }>()
const emit = defineEmits<{ cancel: []; choose: [choice: DriveReference | File | YouTubeVideo | 'picker' | null] }>()
const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
onBeforeUnmount(() => dialog.value?.close())

const link = ref('')
const linkError = ref('')
function useYouTube() {
  const parsed = parseYouTube(link.value)
  if (parsed) emit('choose', { kind: 'youtube', url: canonicalYouTubeUrl(parsed), videoId: parsed.videoId })
  else linkError.value = 'That doesn’t look like a YouTube link.'
}

function upload(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file) emit('choose', file)
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="video-title" @cancel.prevent="emit('cancel')" @keydown.stop>
    <header>
      <h2 id="video-title">{{ replacing ? 'Change video' : 'Add video' }}</h2>
      <button aria-label="Close" @click="emit('cancel')"><FontAwesomeIcon :icon="faXmark" /></button>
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
    <form @submit.prevent="useYouTube">
      <input v-model="link" type="url" placeholder="Paste a YouTube link" aria-label="YouTube link" @input="linkError = ''" />
      <button :disabled="!link.trim()">Use link</button>
      <p v-if="linkError" role="alert">{{ linkError }}</p>
    </form>
    <DriveLibrary :workspace="workspace" selecting @select="emit('choose', $event)" />
    <button v-if="replacing" class="detach" @click="emit('choose', null)">
      <FontAwesomeIcon :icon="faLinkSlash" /> Detach video
    </button>
  </dialog>
</template>

<style scoped>
dialog { width: min(550px, 94vw); max-height: 88dvh; }
header { display: flex; align-items: center; justify-content: space-between; }
h2 { margin: 0; }
header button, .detach { border: 0; }
p { margin: 6px 0 18px; color: var(--muted); font-size: 14px; }
.sources { display: flex; gap: 10px; }
form { display: flex; flex-wrap: wrap; gap: 8px; border-bottom: 1px solid var(--line); padding: 12px 0 18px; }
form input { flex: 1; min-width: 0; }
form p { flex-basis: 100%; margin: 0; color: var(--danger); }
.sources > * { text-align: left; justify-content: start; flex: 1; gap: 12px; padding: 14px; white-space: normal; }
.sources svg { color: var(--accent); font-size: 20px; }
small { display: block; font-weight: 400; color: var(--muted); font-size: 12px; }
.detach { color: var(--danger); padding-left: 0; margin-top: 14px; }
@media (max-width: 460px) {
  .sources > * { flex-direction: column; text-align: center; gap: 6px; padding: 12px 5px; }
}
</style>
