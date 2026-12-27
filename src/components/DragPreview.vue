<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFolderTree } from '@fortawesome/free-solid-svg-icons'

/** What is being dragged, beside the pointer, and room below the tiles to drop it in the open folder. */
defineProps<{ name?: string; point: { x: number; y: number } }>()
</script>

<template>
  <div v-if="name !== undefined" class="room" />
  <Teleport to="body">
    <div v-if="name !== undefined" class="drag-preview" aria-hidden="true" :style="{ transform: `translate(${point.x}px, ${point.y}px)` }">
      <span><FontAwesomeIcon :icon="faFolderTree" /> {{ name }}</span>
    </div>
  </Teleport>
</template>

<style scoped>
.room { height: 72px; }
.drag-preview { position: fixed; z-index: 45; top: 0; left: 0; pointer-events: none; }
/* Above the pointer, where a finger doesn't cover it. */
span {
  position: absolute; left: 10px; bottom: 14px; max-width: 220px; padding: 8px 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  background: var(--paper); border: 1px solid var(--focus); border-radius: 8px; box-shadow: var(--shadow); font-size: 14px; font-weight: 600;
}
svg { margin-right: 4px; color: var(--accent); }
</style>
