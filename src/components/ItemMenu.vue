<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faEllipsis, faFolderTree, faTrashCan } from '@fortawesome/free-solid-svg-icons'
import DropMenu from './DropMenu.vue'

/** The menu of a folder, here or in Drive, or of a Drive video. Breakdowns have `BreakdownMenu`. */
defineProps<{ name: string; busy: boolean; note?: string; /** This user has no right to delete it. */ keep?: boolean; /** Why it can't be deleted right now. */ stays?: string }>()
defineEmits<{ move: []; delete: [] }>()
</script>

<template>
  <DropMenu compact quiet :title="'Actions for ' + name">
    <template #label><FontAwesomeIcon :icon="faEllipsis" /></template>
    <p v-if="note || stays" class="menu-note">{{ note || stays }}</p>
    <button :disabled="busy" @click="$emit('move')">
      <FontAwesomeIcon :icon="faFolderTree" fixed-width /> Move to folder
    </button>
    <template v-if="!keep">
      <div class="menu-divider" />
      <button class="danger" :disabled="busy || !!stays" @click="$emit('delete')"><FontAwesomeIcon :icon="faTrashCan" fixed-width /> Delete</button>
    </template>
  </DropMenu>
</template>
