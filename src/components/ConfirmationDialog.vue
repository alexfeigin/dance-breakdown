<script setup lang="ts">
import { ref } from 'vue'
import { confirmation } from '../composables/confirmation'
import AppDialog from './AppDialog.vue'

const choice = ref<string>()
function finish(answer: false | 'action' | 'alternative') {
  confirmation.value?.finish(answer && { alternative: answer === 'alternative', choice: choice.value })
}
</script>

<template>
  <AppDialog aria-labelledby="confirm-title" aria-describedby="confirm-description" @close="finish(false)">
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
      <button type="button" autofocus @click="finish(false)">{{ confirmation?.cancelLabel || 'Cancel' }}</button>
      <button type="button" class="primary" :class="{ destructive: confirmation?.destructive }"
        :disabled="!!confirmation?.choices && !choice" @click="finish('action')">
        {{ confirmation?.action }}
      </button>
    </div>
  </AppDialog>
</template>

<style scoped>
dialog { width: min(440px, calc(100vw - 32px)); }
p { white-space: pre-line; }
</style>
