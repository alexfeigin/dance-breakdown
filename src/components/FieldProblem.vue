<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleExclamation } from '@fortawesome/free-solid-svg-icons'

/**
 * What is wrong with one field, right beside it. The field itself has `aria-invalid`, which also marks it on screen,
 * and `aria-describedby` with this `id`. Always on the page, so that screen readers announce the text when it appears.
 */
defineProps<{ id: string; text: string }>()
</script>

<template>
  <span :id="id" class="field-problem" role="status"><template v-if="text"><FontAwesomeIcon :icon="faCircleExclamation" /> {{ text }}</template></span>
</template>

<style scoped>
.field-problem { display: block; font-size: 13px; font-weight: 600; line-height: 1.4; color: var(--ink); }
.field-problem:not(:empty) { margin-top: 4px; }
svg { color: var(--danger); }
</style>
