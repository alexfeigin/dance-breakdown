<script setup lang="ts">
import AppMessage from './AppMessage.vue'

/** Shown while the user browses to the folder an item moves to. */
defineProps<{ name: string; busy?: boolean; allowed: boolean; notice?: string }>()
defineEmits<{ move: []; cancel: [] }>()
</script>

<template>
  <div class="move">
    <strong>Choose a folder for “{{ name }}”</strong>
    <button class="primary" :disabled="busy || !allowed" @click="$emit('move')">Move here</button>
    <button :disabled="busy" @click="$emit('cancel')">Cancel move</button>
    <AppMessage v-if="notice" tone="warning" role="status">{{ notice }}</AppMessage>
  </div>
</template>

<style scoped>
.move { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; background: var(--accent-soft); padding: 12px; margin: 12px 0; border-radius: var(--radius); }
strong { margin-right: auto; min-width: 0; overflow-wrap: anywhere; }
.message { flex-basis: 100%; margin: 0; }
</style>
