<script setup lang="ts">
import { onBeforeUnmount, onMounted, useTemplateRef } from 'vue'
import { dialogs } from '../composables/dialogs'

/** Every dialog of the app. It is open for as long as it is on the page. Give it an `aria-labelledby`. */
const emit = defineEmits<{ close: [] }>()
const dialog = useTemplateRef('dialog')
onMounted(() => {
  dialog.value!.showModal()
  dialogs.push(dialog.value!)
})
onBeforeUnmount(() => {
  dialogs.splice(dialogs.indexOf(dialog.value!), 1)
  // While it is still on the page, so that the focus goes back to where it was.
  dialog.value!.close()
})
</script>

<template>
  <!-- `close` on its own: a browser can close it on a second Escape without asking. -->
  <dialog ref="dialog" @cancel.self.prevent="emit('close')" @close.self="emit('close')" @keydown.stop>
    <slot />
  </dialog>
</template>
