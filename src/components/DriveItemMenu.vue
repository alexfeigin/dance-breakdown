<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faEllipsis, faFolderTree } from '@fortawesome/free-solid-svg-icons'
import DropMenu from './DropMenu.vue'

defineProps<{ name: string; busy: boolean }>()
defineEmits<{ move: [] }>()
</script>

<template>
  <DropMenu compact :title="'Actions for ' + name" class="item-menu">
    <template #label><FontAwesomeIcon :icon="faEllipsis" /></template>
    <button :disabled="busy" @click="$emit('move')">
      <FontAwesomeIcon :icon="faFolderTree" /> Move to folder
    </button>
  </DropMenu>
</template>

<style scoped>
.item-menu :deep(summary) { border: 0; color: var(--muted); background: transparent; font-size: 17px; }
.item-menu :deep(summary:hover), .item-menu[open] :deep(summary) { background: var(--accent-soft); }
</style>
