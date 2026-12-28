<script setup lang="ts">
import { computed } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faRotateRight } from '@fortawesome/free-solid-svg-icons'
import { useDriveFolder } from '../composables/driveFolder'
import { useDriveRequests } from '../composables/driveRequests'
import type { Workspace } from '../composables/driveWorkspace'
import { useLifetime } from '../composables/lifetime'
import type { DriveFile } from '../lib/drive/drive'
import { untilAny } from '../lib/signals'
import { exceedsVideoLimit, videoLimitLabel } from '../lib/video/videoSize'
import DriveThumbnail from './DriveThumbnail.vue'
import FolderTile from './FolderTile.vue'
import FolderTrail from './FolderTrail.vue'

/** The Videos folder in Drive, to choose one of its Videos. */
const props = defineProps<{ workspace: Workspace }>()
const emit = defineEmits<{ select: [file: DriveFile] }>()

const target = props.workspace
const { videos } = target
const signal = untilAny(target.signal, useLifetime())
const requests = useDriveRequests(target, signal)
const { busy, run } = requests
const { path, files, folder, folders, refreshing, unread, trail, navigate, read } = useDriveFolder(target, requests, { start: [videos], signal, aside: true })
const items = computed(() => files.value.filter(file => file.mimeType.startsWith('video/')))
const tooLarge = (file: DriveFile) => exceedsVideoLimit(Number(file.size))
const reload = () => run(read)
void navigate(path.value)
</script>

<template>
  <div class="chooser">
    <div class="tools">
      <strong>Your {{ videos.name }} folder</strong>
      <button class="quiet icon-only" title="Refresh" aria-label="Refresh" :disabled="busy" @click="reload">
        <FontAwesomeIcon :icon="faRotateRight" :spin="busy || refreshing" />
      </button>
    </div>
    <FolderTrail v-if="path.length > 1" label="Drive folders" :parts="trail" @open="navigate(path.slice(0, $event + 1))" />
    <p v-if="busy" class="visually-hidden" role="status">Loading Drive files…</p>
    <ul v-if="folders.length || path.length > 1" class="folder-tiles">
      <FolderTile v-if="path.length > 1" key="up" up :name="path.at(-2)!.name" :disabled="busy" @open="navigate(path.slice(0, -1))" />
      <FolderTile v-for="file in folders" :key="file.id" :name="file.name" :disabled="busy" @open="navigate([...path, file])" />
    </ul>
    <ul v-if="items.length" class="tiles">
      <li v-for="file in items" :key="file.id" class="tile">
        <button class="file" :disabled="busy || tooLarge(file)" @click="emit('select', file)">
          <DriveThumbnail :file="file" compact />
          <span>{{ file.name }}<small v-if="tooLarge(file)">Over {{ videoLimitLabel }}</small></span>
        </button>
      </li>
    </ul>
    <div v-else-if="unread && !busy" class="empty-state">
      <p>“{{ folder.name }}” can’t be shown right now. {{ unread }}</p>
      <button :disabled="busy" @click="reload"><FontAwesomeIcon :icon="faRotateRight" /> Retry</button>
    </div>
    <p v-else-if="!folders.length && !busy" class="empty-state">No Videos here yet. Upload one or browse Drive.</p>
  </div>
</template>

<style scoped>
.chooser { min-width: 0; overflow-wrap: anywhere; }
.tools { display: flex; align-items: center; margin: 5px 0; font-size: 14px; }
.tools button { margin-left: auto; }
.file small { display: block; color: var(--danger); }
.empty-state { margin: 14px 0; }
</style>
