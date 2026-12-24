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
      <FontAwesomeIcon :icon="faFolder" /> {{ name }} <FontAwesomeIcon :icon="faChevronRight" class="go" />
    </button>
    <slot />
  </li>
</template>

<style scoped>
.tile { padding-right: 5px; }
</style>
