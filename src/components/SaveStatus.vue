<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck, faCircle, faClock, faRotateRight } from '@fortawesome/free-solid-svg-icons'

/** Whether something is saved, beside that thing. `stale`: Drive may have a newer version. A state, not a message: it stays for as long as it is true. */
defineProps<{ state: 'saved' | 'saving' | 'unsaved' | 'stale' }>()
const icons = { saved: faCheck, saving: faRotateRight, unsaved: faCircle, stale: faClock }
</script>

<template>
  <span class="save-status" :class="state" role="status"><FontAwesomeIcon :icon="icons[state]" :spin="state === 'saving'" /> <span><slot /></span></span>
</template>

<style scoped>
.save-status { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 400; letter-spacing: 0; color: var(--muted); }
.saved { color: var(--accent); }
.unsaved { font-weight: 600; color: var(--ink); }
.unsaved svg { font-size: 8px; color: var(--warning); }
</style>
