<script setup lang="ts">
import { computed } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faBroom, faChevronDown, faRightFromBracket, faUserGroup } from '@fortawesome/free-solid-svg-icons'
import { driveSession } from '../composables/driveSession'
import { tell } from '../composables/messages'
import { accountName } from '../lib/drive/drive'
import { clearVideoCache } from '../lib/video/videoCache'
import DropMenu from './DropMenu.vue'

/** The Drive account of this tab, also while it isn't connected. */
const { workspace, lapsed, switchAccount, disconnect } = driveSession
const email = computed(() => workspace.value ? accountName(workspace.value.account) : lapsed.value?.email)

async function clearVideos() {
  if (await clearVideoCache()) tell('Video cache cleared')
  else tell('The Video cache was not cleared. Some Videos are in use or storage is unavailable. Close other tabs and retry.', { tone: 'error' })
}
</script>

<template>
  <DropMenu title="Drive account" class="account">
    <template #label>
      <span>{{ email || 'Account' }}</span>
      <FontAwesomeIcon :icon="faChevronDown" />
    </template>
    <div class="menu-label">{{ workspace ? 'Connected to Google Drive' : 'Not connected' }}</div>
    <button @click="switchAccount"><FontAwesomeIcon :icon="faUserGroup" fixed-width /> Switch account</button>
    <button @click="clearVideos"><FontAwesomeIcon :icon="faBroom" fixed-width /> Clear Video cache</button>
    <button @click="disconnect"><FontAwesomeIcon :icon="faRightFromBracket" fixed-width /> Disconnect</button>
  </DropMenu>
</template>

<style scoped>
.account { min-width: 0; flex-shrink: 1; }
.account :deep(summary) { background: transparent; border-color: transparent; color: var(--accent); padding-inline: 5px; }
.account span { overflow: hidden; text-overflow: ellipsis; }
.account :deep(.menu-label) { text-transform: none; letter-spacing: 0; font-size: 13px; }
</style>
