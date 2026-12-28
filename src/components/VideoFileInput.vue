<script setup lang="ts">
/** Chooses a video file of this device. Put it in a `<label class="btn">`. */
const emit = defineEmits<{ choose: [file: File] }>()
function chosen(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file) emit('choose', file)
}
</script>

<template>
  <input class="visually-hidden" type="file" accept="video/*,.mov,.mp4,.webm,.m4v" @change="chosen" />
</template>
