<script setup lang="ts">
import { computed } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck } from '@fortawesome/free-solid-svg-icons'
import type { ImagePart } from '../lib/breakdown/splitParts'
import AppDialog from './AppDialog.vue'

/** Sending a handout that takes several images, one after the other. */
const props = defineProps<{ images: ImagePart[]; canCopy: boolean; canShare: boolean }>()
const emit = defineEmits<{ copy: [part: ImagePart]; download: [part: ImagePart]; downloadAll: []; share: []; close: [] }>()

/** The part after the one on the clipboard. It has the main button, so the order is easy to follow. */
const nextPart = computed(() => props.canCopy ? props.images[props.images.findIndex(p => p.copied) + 1] : undefined)
</script>

<template>
  <AppDialog class="parts-dialog" aria-labelledby="parts-heading" @close="emit('close')">
    <h2 id="parts-heading">Send in {{ images.length }} images</h2>
    <p class="intro">
      This Breakdown is long, so it’s split into {{ images.length }} images that stay readable in WhatsApp.
      <template v-if="images[0]?.copied">
        <strong>Part 1 is already on your clipboard.</strong> Paste it, then come back here and copy the next part.
      </template>
      <template v-else-if="canCopy">Copy each part and paste it, in order.</template>
      <template v-else>This browser can’t copy images, so download them and send them in order.</template>
    </p>
    <ol class="parts">
      <li v-for="part in images" :key="part.number" :class="{ copied: part.copied }">
        <img :src="part.url" :alt="`Part ${part.number}`" />
        <div class="part-info">
          <strong>Part {{ part.number }} of {{ images.length }}</strong>
          <span class="muted">{{ part.label }}</span>
        </div>
        <div class="part-actions">
          <button v-if="canCopy" type="button" :class="{ primary: part === nextPart }" @click="emit('copy', part)">
            <template v-if="part.copied"><FontAwesomeIcon :icon="faCheck" /> Copied</template>
            <template v-else>Copy</template>
          </button>
          <button type="button" class="small quiet" @click="emit('download', part)">Download</button>
        </div>
      </li>
    </ol>
    <div class="dialog-actions">
      <button v-if="canShare" type="button" @click="emit('share')">Share all…</button>
      <button type="button" @click="emit('downloadAll')">Download all</button>
      <button type="button" :class="{ primary: !nextPart }" @click="emit('close')">Done</button>
    </div>
  </AppDialog>
</template>

<style scoped>
.parts-dialog { width: min(94vw, 560px); }
.intro { color: var(--muted); }
.intro strong { color: var(--ink); font-weight: 600; }
.parts { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; max-height: 60vh; overflow-y: auto; }
.parts li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.parts li.copied { border-color: var(--focus); background: #f6faf7; }
.parts img { width: 64px; height: 84px; object-fit: cover; object-position: top; border: 1px solid var(--line); border-radius: 4px; flex: 0 0 auto; background: #fff; }
.part-info { flex: 1; min-width: 0; display: grid; font-size: 14px; }
.part-info .muted { font-size: 13px; }
.part-actions { display: flex; flex-direction: column; align-items: stretch; gap: 4px; }
</style>
