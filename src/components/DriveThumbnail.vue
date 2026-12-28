<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFilm } from '@fortawesome/free-solid-svg-icons'
import type { DriveFile } from '../lib/drive/drive'

const props = defineProps<{ file: DriveFile; compact?: boolean }>()
const failed = ref(false)
watch(() => props.file, () => { failed.value = false })

// Drive issues short-lived image links. Let the browser display them without
// forwarding the app's bearer token or reading cross-origin image data.
const source = computed(() => {
  const { thumbnailLink, capabilities } = props.file
  if (capabilities?.canDownload && thumbnailLink && /^https:\/\/lh[0-9]+\.googleusercontent\.com\//.test(thumbnailLink)) {
    return thumbnailLink
  }
  return undefined
})
</script>

<template>
  <span class="thumbnail" :class="{ compact }" aria-hidden="true">
    <img v-if="source && !failed" :key="source" loading="lazy" referrerpolicy="no-referrer" :src="source" alt="" @error="failed = true" />
    <FontAwesomeIcon v-else :icon="faFilm" />
  </span>
</template>

<style scoped>
.thumbnail { display: grid; place-items: center; aspect-ratio: 16 / 9; background: var(--accent-soft); color: var(--accent); font-size: 26px; overflow: hidden; border-radius: var(--radius) var(--radius) 0 0; }
.compact { flex: none; width: min(38%, 112px); border-radius: 6px; font-size: 20px; }
img { width: 100%; height: 100%; min-height: 0; object-fit: contain; background: #18211f; }
</style>
