<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronRight, faFileLines } from '@fortawesome/free-solid-svg-icons'
import type { DriveFile } from '../lib/drive'

defineProps<{ files: readonly DriveFile[] }>()
</script>

<template>
  <div class="recents">
    <RouterLink v-for="item in files" :key="item.id" :to="{ name: 'drive', params: { fileId: item.id }, query: { from: 'recent' } }">
      <FontAwesomeIcon :icon="faFileLines" /> {{ item.name }} <FontAwesomeIcon :icon="faChevronRight" />
    </RouterLink>
  </div>
</template>

<style scoped>
a { display: flex; align-items: center; padding: 14px 6px; gap: 10px; border-bottom: 1px solid var(--line); text-decoration: none; }
a:hover { background: var(--accent-soft); }
svg { color: var(--accent); font-size: 17px; }
svg + svg { margin-left: auto; color: var(--muted); font-size: 12px; }
</style>
