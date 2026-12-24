<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons'

/** Shown while the user browses to the folder an item moves to. */
defineProps<{ name: string; busy?: boolean; allowed: boolean; notice?: string }>()
defineEmits<{ move: []; cancel: [] }>()
</script>

<template>
  <div class="move">
    <strong>Choose a folder for “{{ name }}”</strong>
    <button class="primary" :disabled="busy || !allowed" @click="$emit('move')">Move here</button>
    <button :disabled="busy" @click="$emit('cancel')">Cancel move</button>
    <p v-if="notice" class="notice" role="status"><FontAwesomeIcon :icon="faCircleInfo" /> {{ notice }}</p>
  </div>
</template>

<style scoped>
.move { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; background: var(--accent-soft); padding: 12px; margin: 12px 0; }
strong { margin-right: auto; min-width: 0; overflow-wrap: anywhere; }
.notice { flex-basis: 100%; margin: 0; }
.notice svg { color: var(--accent); }
</style>
