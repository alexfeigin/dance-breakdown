<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faEllipsis, faFolderTree } from '@fortawesome/free-solid-svg-icons'
import DropMenu from './DropMenu.vue'

/** The menu of a folder, here or in Drive, or of a Drive video. Breakdowns have `BreakdownMenu`. */
defineProps<{ name: string; busy: boolean; note?: string }>()
defineEmits<{ move: [] }>()
</script>

<template>
  <DropMenu compact quiet :title="'Actions for ' + name">
    <template #label><FontAwesomeIcon :icon="faEllipsis" /></template>
    <p v-if="note" class="note">{{ note }}</p>
    <button :disabled="busy" @click="$emit('move')">
      <FontAwesomeIcon :icon="faFolderTree" /> Move to folder
    </button>
  </DropMenu>
</template>

<style scoped>
.note { margin: 6px 10px 4px; font-size: 12px; color: var(--muted); }
</style>
