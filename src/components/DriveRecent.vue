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
const address = (file: DriveFile) => ({ name: 'drive', params: { fileId: file.id }, query: { from: 'recent' } })
const isOpening = (file: DriveFile) => !!props.opening && router.resolve(address(file)).fullPath === props.opening
</script>

<template>
  <div class="recents">
    <RouterLink v-for="item in files" :key="item.id" :to="address(item)" :aria-busy="isOpening(item)">
      <FontAwesomeIcon :icon="faFileLines" /> {{ item.name }}
      <span v-if="isOpening(item)" class="muted" role="status">Opening…</span>
      <FontAwesomeIcon :icon="faChevronRight" />
    </RouterLink>
  </div>
</template>

<style scoped>
a { display: flex; align-items: center; padding: 14px 6px; gap: 10px; border-bottom: 1px solid var(--line); text-decoration: none; }
a:hover { background: var(--accent-soft); }
svg { color: var(--accent); font-size: 17px; }
svg:last-child { margin-left: auto; color: var(--muted); font-size: 12px; }
</style>
