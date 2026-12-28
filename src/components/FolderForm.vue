<script setup lang="ts">
import { onMounted, ref, useId, useTemplateRef } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faXmark } from '@fortawesome/free-solid-svg-icons'
import FieldProblem from './FieldProblem.vue'

defineProps<{ busy?: boolean; /** What is wrong with the name. */ problem?: string }>()
const emit = defineEmits<{ create: [name: string]; cancel: []; edited: [] }>()
const problemId = useId()
const name = ref('')
const input = useTemplateRef('input')
onMounted(() => input.value?.focus())
function create() {
  if (name.value.trim()) emit('create', name.value.trim())
}
</script>

<template>
  <form @submit.prevent="create" @keydown.esc="emit('cancel')">
    <input ref="input" v-model="name" :disabled="busy" type="text" aria-label="Folder name" placeholder="Folder name" required
      :aria-invalid="!!problem" :aria-describedby="problemId" @input="emit('edited')" />
    <button class="primary" :disabled="busy || !name.trim()">Create folder</button>
    <button type="button" class="quiet icon-only" aria-label="Cancel" :disabled="busy" @click="emit('cancel')"><FontAwesomeIcon :icon="faXmark" /></button>
    <FieldProblem :id="problemId" class="problem" :text="problem ?? ''" />
  </form>
</template>

<style scoped>
form { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 14px; margin-bottom: 12px; }
input { flex: 1; width: 0; min-width: 110px; }
.problem { flex-basis: 100%; }
.problem:empty { display: none; }
</style>
