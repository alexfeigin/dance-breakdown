<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronRight } from '@fortawesome/free-solid-svg-icons'

/** The way to the open folder. The last part is where the user is. */
defineProps<{ label: string; parts: { name: string; disabled?: boolean }[] }>()
defineEmits<{ open: [index: number] }>()
</script>

<template>
  <nav :aria-label="label">
    <template v-for="(part, i) in parts" :key="i">
      <FontAwesomeIcon v-if="i" :icon="faChevronRight" />
      <strong v-if="i === parts.length - 1" aria-current="location">{{ part.name }}</strong>
      <button v-else :disabled="part.disabled" @click="$emit('open', i)">{{ part.name }}</button>
    </template>
  </nav>
</template>

<style scoped>
nav { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; margin-bottom: 12px; }
button { background: transparent; border: 0; color: var(--accent); padding: 4px 0; text-decoration: underline; }
svg { color: var(--muted); font-size: 11px; }
</style>
