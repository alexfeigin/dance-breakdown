<script setup lang="ts">
import SaveStatus from './SaveStatus.vue'
import { keptAside, saveStatus } from '../composables/store'
</script>

<template>
  <SaveStatus v-if="saveStatus === 'saved'" state="saved">Saved on this browser</SaveStatus>
  <SaveStatus v-else-if="saveStatus === 'error'" state="unsaved">{{ keptAside ? 'Not saved yet' : 'Only in this tab' }}</SaveStatus>
  <SaveStatus v-else state="saving">Saving…</SaveStatus>
</template>
