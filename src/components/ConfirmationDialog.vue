<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { confirmation } from '../composables/confirmation'

const dialog = ref<HTMLDialogElement>()
onMounted(() => dialog.value?.showModal())
const choice = ref<string>()
function finish(answer: false | 'action' | 'alternative') {
  dialog.value?.close()
  confirmation.value?.finish(answer && { alternative: answer === 'alternative', choice: choice.value })
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="confirm-title" aria-describedby="confirm-description"
    @cancel.prevent="finish(false)" @keydown.stop>
    <h2 id="confirm-title">{{ confirmation?.title }}</h2>
    <p id="confirm-description">{{ confirmation?.message }}</p>
    <fieldset v-if="confirmation?.choices" aria-labelledby="confirm-title">
      <label v-for="option in confirmation.choices" :key="option.value">
        <input v-model="choice" type="radio" name="choice" :value="option.value" />
        <span>{{ option.label }}<small>{{ option.detail }}</small></span>
      </label>
    </fieldset>
    <button v-if="confirmation?.alternative" type="button" class="alternative" @click="finish('alternative')">{{ confirmation.alternative }}</button>
    <div class="dialog-actions">
      <button type="button" autofocus @click="finish(false)">{{ confirmation?.cancelLabel || 'Cancel' }}</button>
      <button type="button" class="primary" :class="{ destructive: confirmation?.destructive }"
        :disabled="!!confirmation?.choices && !choice" @click="finish('action')">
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
fieldset { border: 0; padding: 0; margin: 0 0 14px; min-width: 0; }
label { display: flex; gap: 10px; align-items: flex-start; padding: 10px; border-radius: 8px; font-weight: 600; cursor: pointer; }
label:has(input:checked) { background: var(--accent-soft); }
input { width: 17px; height: 17px; margin: 2px 0 0; flex-shrink: 0; accent-color: var(--accent); }
small { display: block; font-weight: 400; font-size: 13px; color: var(--muted); }
.alternative { background: transparent; border: 0; padding: 4px 0; color: var(--accent); text-decoration: underline; }
</style>
