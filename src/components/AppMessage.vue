<script setup lang="ts">
import { computed } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCircleExclamation, faCircleInfo, faRotateRight, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'

/**
 * Every message about a page, section or dialog. `error`: it didn't work. `warning`: nothing failed for good, but
 * the user should know or decide. `info`: an outcome. `busy`: work in progress, without a box, because it soon goes.
 * Mistakes in one field use `.field-error` beside it.
 */
const { tone = 'info', role } = defineProps<{ tone?: 'error' | 'warning' | 'info' | 'busy'; role?: 'alert' | 'status' }>()
const icons = { error: faCircleExclamation, warning: faTriangleExclamation, info: faCircleInfo, busy: faRotateRight }
const announced = computed(() => role ?? (tone === 'error' || tone === 'warning' ? 'alert' : 'status'))
</script>

<template>
  <p class="message" :class="tone" :role="announced">
    <FontAwesomeIcon :icon="icons[tone]" :spin="tone === 'busy'" />
    <span><slot /></span>
  </p>
</template>

<style scoped>
.message {
  display: flex; gap: 9px; margin: 0 0 12px; padding: 9px 12px; min-width: 0;
  border: 1px solid transparent; border-radius: 8px; font-size: 14px; line-height: 1.45; text-align: left; overflow-wrap: anywhere;
}
.message > span { min-width: 0; }
svg { flex: none; margin-top: 3px; }
.error { background: var(--danger-soft); border-color: var(--danger-line); color: var(--danger-dark); }
.warning { background: var(--warning-soft); border-color: var(--warning-line); color: var(--warning); }
.info { background: var(--accent-soft); color: var(--accent-dark); }
.busy { padding-inline: 0; color: var(--muted); }
.message :deep(a) { color: inherit; font-weight: 600; }
</style>
