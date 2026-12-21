<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { confirmation } from '../composables/confirmation'

const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
function finish(accepted: boolean) {
  dialog.value?.close()
  confirmation.value?.finish(accepted)
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="confirm-title" aria-describedby="confirm-description"
    @cancel.prevent="finish(false)" @keydown.stop>
    <h2 id="confirm-title">{{ confirmation?.title }}</h2>
    <p id="confirm-description">{{ confirmation?.message }}</p>
    <div class="dialog-actions">
      <button type="button" autofocus @click="finish(false)">{{ confirmation?.cancelLabel || 'Cancel' }}</button>
      <button type="button" class="primary" :class="{ destructive: confirmation?.destructive }" @click="finish(true)">
        {{ confirmation?.action }}
      </button>
    </div>
  </dialog>
</template>

<style scoped>
dialog { width: min(440px, calc(100vw - 32px)); overflow-wrap: anywhere; }
p { white-space: pre-line; }
button.destructive { background: var(--danger); border-color: var(--danger); }
.dialog-actions { flex-wrap: wrap; }
</style>
