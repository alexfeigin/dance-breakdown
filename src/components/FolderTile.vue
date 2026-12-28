<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowTurnUp, faChevronRight, faFolder } from '@fortawesome/free-solid-svg-icons'

/** A folder in a list of class `folder-tiles`. The slot is its menu. `up`: the way back to this folder from the one on screen. */
defineProps<{ name: string; disabled?: boolean; up?: boolean }>()
defineEmits<{ open: [] }>()
</script>

<template>
  <li class="tile" :class="{ 'with-menu': !up }">
    <button v-if="up" class="file" :disabled="disabled" :aria-label="'Up to ' + name" @click="$emit('open')">
      <FontAwesomeIcon :icon="faArrowTurnUp" /> ..
    </button>
    <button v-else class="file" :disabled="disabled" @click="$emit('open')">
      <FontAwesomeIcon :icon="faFolder" /> {{ name }} <FontAwesomeIcon :icon="faChevronRight" class="go" />
    </button>
    <slot />
  </li>
</template>

<style scoped>
.with-menu { padding-right: 5px; }
</style>
