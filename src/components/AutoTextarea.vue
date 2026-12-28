<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, useTemplateRef, watch } from 'vue'
import { tidyText } from '../lib/breakdown/autocap'
import { settings } from '../composables/settings'

const props = withDefaults(defineProps<{ minHeight?: number; tidy?: boolean }>(), { minHeight: 70, tidy: false })
const model = defineModel<string>({ required: true })

/** Fix capitalisation once the user is done with the field, never while typing. */
function onBlur() {
  if (!props.tidy || !settings.autoCapitalize) return
  const tidied = tidyText(model.value)
  if (tidied !== model.value) model.value = tidied
}
const el = useTemplateRef('el')
defineExpose({ focus: () => el.value?.focus(), el })

function resize() {
  const area = el.value
  if (!area || !area.offsetParent) return
  area.style.height = 'auto'
  area.style.height = Math.max(area.scrollHeight + 2, props.minHeight) + 'px'
}

let lastWidth = 0
const observer = new ResizeObserver(entries => {
  const width = entries[0]?.contentRect.width ?? 0
  if (width !== lastWidth) {
    lastWidth = width
    resize()
  }
})
onMounted(() => {
  if (el.value) observer.observe(el.value)
  resize()
})
onBeforeUnmount(() => observer.disconnect())
watch(model, () => nextTick(resize))
</script>

<template>
  <textarea ref="el" v-model="model" rows="2" :style="{ minHeight: minHeight + 'px' }" @input="resize" @blur="onBlur" />
</template>
