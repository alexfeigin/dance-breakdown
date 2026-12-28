<script setup lang="ts">
import { computed } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFile, faPlus, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import type { DriveFile } from '../lib/drive/drive'
import { exceedsVideoLimit, videoLimitLabel } from '../lib/video/videoSize'
import DriveThumbnail from './DriveThumbnail.vue'
import ItemMenu from './ItemMenu.vue'

/** A Video in Drive, or another file that isn't a Breakdown. */
const props = defineProps<{
  file: DriveFile
  busy: boolean
  /** Why the menu can't be used. */
  note?: string
  /** A Breakdown can be begun with it from here. */
  startable: boolean
  /** That Breakdown is being opened. */
  starting: boolean
}>()
const emit = defineEmits<{ start: []; move: []; delete: [] }>()
const isVideo = computed(() => props.file.mimeType.startsWith('video/'))
</script>

<template>
  <li class="panel footer-tile video-tile">
    <div>
      <DriveThumbnail v-if="isVideo" :file="file" />
      <span class="file">
        <FontAwesomeIcon v-if="!isVideo" :icon="faFile" />
        {{ file.name }}
      </span>
    </div>
    <div class="video-footer">
      <small v-if="isVideo && exceedsVideoLimit(Number(file.size))">Over {{ videoLimitLabel }}</small>
      <button v-else-if="startable && isVideo && file.capabilities?.canDownload" class="start small" :disabled="busy"
        :aria-label="'Create Breakdown with ' + file.name" @click="emit('start')">
        <FontAwesomeIcon :icon="starting ? faRotateRight : faPlus" :spin="starting" /> Create Breakdown
      </button>
      <ItemMenu :name="file.name" :busy="busy" :note="note" :keep="!file.capabilities?.canTrash" @move="emit('move')" @delete="emit('delete')" />
    </div>
  </li>
</template>

<style scoped>
.video-footer { display: flex; align-items: center; gap: 8px; padding: 6px 5px 6px 12px; border-top: 1px solid var(--line); }
.video-footer > :last-child { margin-left: auto; }
.video-footer small { color: var(--danger); font-size: 13px; }
.start { color: var(--accent-dark); min-height: 34px; }
.file { display: flex; align-items: center; gap: 10px; padding: 12px 14px; font-size: 14px; font-weight: 600; }
.file svg { color: var(--accent); font-size: 17px; }
</style>
