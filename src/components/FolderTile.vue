<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronRight, faFolder } from '@fortawesome/free-solid-svg-icons'

/** A folder in a list of class `folders`. The slot is its menu. */
defineProps<{ name: string; disabled?: boolean }>()
defineEmits<{ open: [] }>()
</script>

<template>
  <li class="tile">
    <button class="file" :disabled="disabled" @click="$emit('open')">
      <FontAwesomeIcon :icon="faFolder" /> {{ name }} <FontAwesomeIcon :icon="faChevronRight" />
    </button>
    <slot />
  </li>
</template>

<style scoped>
.tile { display: flex; align-items: center; min-width: 0; border-radius: 9px; background: var(--paper); border: 1px solid var(--line); padding-right: 5px; }
.file { flex: 1; display: flex; align-items: center; gap: 10px; padding: 12px 14px; border: 0; background: transparent; text-align: left; justify-content: flex-start; white-space: normal; overflow-wrap: anywhere; font-size: 14px; font-weight: 600; color: var(--ink); min-width: 0; }
.file:hover { background: var(--accent-soft); }
.file svg { color: var(--accent); font-size: 17px; }
.file svg + svg { margin-left: auto; color: var(--muted); font-size: 12px; }
</style>
