<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFolderTree, faTrashCan } from '@fortawesome/free-solid-svg-icons'

/** What is being dragged, beside the pointer, a bin to delete it, and room below the tiles to drop it in the open folder. */
defineProps<{ name?: string; point: { x: number; y: number }; bin: boolean; /** A drop now would delete. */ overBin: boolean }>()
const binElement = useTemplateRef('binElement')
defineExpose({ bin: binElement })
</script>

<template>
  <div v-if="name !== undefined" class="room" />
  <Teleport to="body">
    <!-- Only for the pointer that drags. The menu of each tile has Delete too. -->
    <div v-if="bin" ref="binElement" class="bin" :class="{ over: overBin }" aria-hidden="true">
      <FontAwesomeIcon :icon="faTrashCan" /> Delete
    </div>
    <div v-if="name !== undefined" class="drag-preview" aria-hidden="true" :style="{ transform: `translate(${point.x}px, ${point.y}px)` }">
      <span><FontAwesomeIcon :icon="faFolderTree" /> {{ name }}</span>
    </div>
  </Teleport>
</template>

<style scoped>
.room { height: 72px; }
/* At the bottom center, above the edge where the page scrolls (`edge` in `tileDrag.ts`). */
.bin {
  position: fixed; z-index: 38; left: 0; right: 0; margin-inline: auto; bottom: calc(78px + env(safe-area-inset-bottom));
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; width: 72px; height: 64px;
  background: var(--paper); border: 2px dashed var(--danger); border-radius: var(--radius);
  /* A light ring and a red glow, so that it hovers over the tiles instead of looking like one. */
  box-shadow: 0 0 0 6px rgba(243, 245, 241, .92), 0 0 0 7px rgba(160, 50, 45, .25), 0 6px 26px 8px rgba(160, 50, 45, .35);
  color: var(--danger); font-size: 13px; font-weight: 600; user-select: none; -webkit-user-select: none;
}
.bin svg { font-size: 18px; }
/* On a phone, lower than a folder's tile and much narrower. */
@media (max-width: 600px), (max-height: 500px) {
  .bin { width: 56px; height: 42px; gap: 1px; font-size: 11px; line-height: 1.2; }
  .bin svg { font-size: 15px; }
}
.bin.over { background: var(--danger); border-style: solid; color: #fff; }
@media (prefers-reduced-motion: no-preference) {
  .bin { transition: transform .12s; }
  .bin.over { transform: scale(1.12); }
}
.drag-preview { position: fixed; z-index: 45; top: 0; left: 0; pointer-events: none; }
/* Above the pointer, where a finger doesn't cover it. */
span {
  position: absolute; left: 10px; bottom: 14px; max-width: 220px; padding: 8px 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  background: var(--paper); border: 1px solid var(--focus); border-radius: 8px; box-shadow: var(--shadow); font-size: 14px; font-weight: 600;
}
span svg { margin-right: 4px; color: var(--accent); }
</style>
