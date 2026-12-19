<script setup lang="ts">
import { nextTick, ref } from 'vue'

const dialog = ref<HTMLDialogElement>()
const output = ref<HTMLTextAreaElement>()
const text = ref('')

async function show(value: string) {
  text.value = value
  dialog.value?.showModal()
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
  <dialog ref="dialog" aria-labelledby="copy-heading">
    <h2 id="copy-heading">Copy your lesson plan</h2>
    <p>Automatic clipboard access is unavailable here. The text is selected for you to copy manually.</p>
    <textarea ref="output" :value="text" readonly aria-label="Complete lesson plan" style="height: 50vh" />
    <div class="dialog-actions">
      <button type="button" @click="selectAll">Select all</button>
      <button type="button" @click="dialog?.close()">Done</button>
    </div>
  </dialog>
</template>
