<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faPlus, faRotateRight } from '@fortawesome/free-solid-svg-icons'

/** Beside a section's heading, which says where the new Breakdown goes. Screen readers hear the place too. */
defineProps<{ place: string; busy?: boolean }>()
</script>

<template>
  <button type="button" class="primary small" :aria-label="'Create ' + place">
    <FontAwesomeIcon :icon="busy ? faRotateRight : faPlus" :spin="busy" /> Create
  </button>
</template>

<style scoped>
button { flex: none; min-height: 34px; }
</style>
