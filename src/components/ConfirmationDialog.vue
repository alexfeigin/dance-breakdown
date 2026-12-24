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
    <fieldset v-if="confirmation?.choices" class="choices" aria-labelledby="confirm-title">
      <label v-for="option in confirmation.choices" :key="option.value">
        <input v-model="choice" type="radio" name="choice" :value="option.value" />
        <span>{{ option.label }}<small>{{ option.detail }}</small></span>
      </label>
    </fieldset>
    <button v-if="confirmation?.alternative" type="button" class="link" @click="finish('alternative')">{{ confirmation.alternative }}</button>
    <div class="dialog-actions">
      <button v-if="!confirmation?.acknowledge" type="button" autofocus @click="finish(false)">{{ confirmation?.cancelLabel || 'Cancel' }}</button>
      <button type="button" class="primary" :autofocus="confirmation?.acknowledge" :class="{ destructive: confirmation?.destructive }"
        :disabled="!!confirmation?.choices && !choice" @click="finish('action')">
        {{ confirmation?.action }}
      </button>
    </div>
  </dialog>
</template>

<style scoped>
dialog { width: min(440px, calc(100vw - 32px)); }
p { white-space: pre-line; }
</style>
