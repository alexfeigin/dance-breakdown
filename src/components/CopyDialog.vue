<script setup lang="ts">
import { nextTick, ref, useTemplateRef } from 'vue'
import AppDialog from './AppDialog.vue'

const open = ref(false)
const output = useTemplateRef('output')
const text = ref('')

async function show(value: string) {
  text.value = value
  open.value = true
  await nextTick()
  selectAll()
}
function selectAll() {
  output.value?.focus()
  output.value?.select()
}
defineExpose({ show })
</script>

<template>
  <AppDialog v-if="open" aria-labelledby="copy-heading" @close="open = false">
    <h2 id="copy-heading">Copy your Breakdown</h2>
    <p>Automatic clipboard access is unavailable here. The text is selected for you to copy manually.</p>
    <textarea ref="output" :value="text" readonly aria-label="Complete Breakdown" style="height: 50vh" />
    <div class="dialog-actions">
      <button type="button" @click="selectAll">Select all</button>
      <button type="button" class="primary" @click="open = false">Done</button>
    </div>
  </AppDialog>
</template>
