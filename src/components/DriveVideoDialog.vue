<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCloud } from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/driveWorkspace'
import type { NewVideo } from '../lib/drive/driveVideoChoice'
import DriveVideoFolder from './DriveVideoFolder.vue'
import VideoDialog from './VideoDialog.vue'

defineProps<{ workspace: Workspace; replacing: boolean }>()
const emit = defineEmits<{ cancel: []; choose: [choice: NewVideo | 'picker'] }>()
</script>

<template>
  <VideoDialog :replacing="replacing" file="Upload Video" hint="From this device" @cancel="emit('cancel')" @open="emit('choose', $event)" @detach="emit('choose', null)">
    <template #sources>
      <button @click="emit('choose', 'picker')">
        <FontAwesomeIcon :icon="faCloud" />
        <span>Browse Drive<small>Including shared files</small></span>
      </button>
    </template>
    <DriveVideoFolder :workspace="workspace" @select="emit('choose', $event)" />
  </VideoDialog>
</template>
