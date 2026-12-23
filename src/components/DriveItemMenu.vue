<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faEllipsis, faFolderTree } from '@fortawesome/free-solid-svg-icons'
import DropMenu from './DropMenu.vue'

/** The menu of a folder or video. Breakdowns have `BreakdownMenu`. */
defineProps<{ name: string; busy: boolean }>()
defineEmits<{ move: [] }>()
</script>

<template>
  <DropMenu compact quiet :title="'Actions for ' + name">
    <template #label><FontAwesomeIcon :icon="faEllipsis" /></template>
    <button :disabled="busy" @click="$emit('move')">
      <FontAwesomeIcon :icon="faFolderTree" /> Move to folder
    </button>
  </DropMenu>
</template>
