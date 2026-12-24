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
    <p v-if="note" class="menu-note">{{ note }}</p>
    <button :disabled="busy" @click="$emit('move')">
      <FontAwesomeIcon :icon="faFolderTree" fixed-width /> Move to folder
    </button>
  </DropMenu>
</template>
