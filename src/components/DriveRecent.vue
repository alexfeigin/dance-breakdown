<script setup lang="ts">
import { useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronRight, faFileLines } from '@fortawesome/free-solid-svg-icons'
import type { DriveFile } from '../lib/drive'

const props = defineProps<{
  files: readonly DriveFile[]
  /** The address of the Breakdown that opens once Drive is connected again. */
  opening?: string
}>()
const router = useRouter()
const address = (file: DriveFile) => ({ name: 'drive', params: { fileId: file.id }, query: { from: 'recent', edit: '1' } })
const isOpening = (file: DriveFile) => !!props.opening && router.resolve(address(file)).fullPath === props.opening
</script>

<template>
  <div class="recents">
    <RouterLink v-for="item in files" :key="item.id" :to="address(item)" :aria-busy="isOpening(item)" class="tile">
      <span class="file">
        <FontAwesomeIcon :icon="faFileLines" /> <span>{{ item.name }}</span>
        <span v-if="isOpening(item)" class="muted" role="status">Opening…</span>
        <FontAwesomeIcon :icon="faChevronRight" class="go" />
      </span>
    </RouterLink>
  </div>
</template>

<style scoped>
.recents { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 8px; margin-top: 14px; }
.tile { text-decoration: none; }
.tile:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
</style>
