<script setup lang="ts">
import { computed } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowLeft, faArrowUpRightFromSquare, faCloud, faCopy, faEye, faFloppyDisk,
  faFolderOpen, faKey, faLock, faPen, faRotateRight, faShareNodes, faUserGroup,
} from '@fortawesome/free-solid-svg-icons'
import type { driveEdits } from '../composables/driveEdits'
import type { Mode } from '../composables/driveScreens'
import { driveSession } from '../composables/driveSession'
import { peekDraft } from '../lib/drive/driveDraft'
import { driveUrl, type linkedFiles } from '../lib/drive/driveSharing'
import SaveStatus from './SaveStatus.vue'

/**
 * The bar over a Drive Breakdown: its connection, what can be done with the file and, without a Breakdown on
 * screen, why that is and what helps.
 */
const props = defineProps<{
  fileId: string
  edits: ReturnType<typeof driveEdits>
  /** What the address links to. */
  link: ReturnType<typeof linkedFiles>
  mode: Mode
  printing: boolean
  /** The Breakdown is on screen. */
  shown: boolean
  opening: boolean
  managing: boolean
  /** Someone else's unsaved edits are on this page. */
  wrongAccount: boolean
  /** The Breakdown stays on screen until its account is connected again. */
  waiting: boolean
  /** How opening the Breakdown goes, or why it isn't on screen. */
  status: string
  saveState?: { state: 'saved' | 'saving' | 'unsaved' | 'stale'; text: string }
}>()
const emit = defineEmits<{
  edit: []; authorize: [browse?: boolean]; retry: []; recover: []; discard: []; refresh: []; save: []; share: []; copy: []
}>()

const { workspace, lapsed, connect, switchAccount, connecting, cancel } = driveSession
const { sync, editing: { moved } } = props.edits
const { absent, conflict, leftBehind, deciding, unavailableDraft, file: documentFile, editable, dirty, durable, saving, failure, refreshError } = sync
const recovery = computed(() => !documentFile.value && !props.opening && !dirty.value && !unavailableDraft.value)
/** These screens have no place of their own for the save status. */
const bare = computed(() => props.printing || props.mode === 'cut')

/** After a reload, edits that wait in this browser for the account to reconnect. */
const storedDraft = computed(() => {
  if (workspace.value || !lapsed.value) return false
  try {
    return !!peekDraft(lapsed.value.account, props.fileId).breakdown
  } catch {
    // Unreadable storage is no reason to promise anything.
    return false
  }
})
/** Why the Breakdown isn't on screen, or can't be saved right now. */
const disconnected = computed(() => {
  if (props.wrongAccount) {
    return durable.value ? 'Reconnect the original account to recover edits.'
      : 'Your unsaved edits are only in this tab. Keep it open and reconnect the original account.'
  }
  if (dirty.value || storedDraft.value) {
    return !dirty.value || durable.value ? 'Your changes are only on this device until Google Drive is connected again.' : 'Your changes are only in this tab until Google Drive is connected again. Keep it open.'
  }
  if (props.waiting) return 'Google Drive isn’t connected. Changes stay on this device until it is.'
  return lapsed.value ? 'Reconnect to open this Breakdown.' : 'Connect to open this Drive Breakdown.'
})
/** Why the Breakdown isn't on screen, or that it is on its way. */
const news = computed(() => failure.value || refreshError.value || props.status)
</script>

<template>
  <div class="drive-bar" :class="{ recovery }">
    <RouterLink to="/"><FontAwesomeIcon :icon="faArrowLeft" /> All Breakdowns</RouterLink>
    <h2 v-if="recovery">
      <FontAwesomeIcon :icon="workspace ? faLock : faCloud" /> Open Drive Breakdown
    </h2>
    <template v-if="!workspace || wrongAccount">
      <SaveStatus v-if="saveState && waiting && bare" :state="saveState.state">{{ saveState.text }}</SaveStatus>
      <span role="status">{{ disconnected }}</span>
      <button v-if="connecting" @click="cancel">Cancel sign-in</button>
      <button v-else-if="wrongAccount" class="primary" @click="switchAccount"><FontAwesomeIcon :icon="faUserGroup" /> Switch account</button>
      <template v-else-if="lapsed">
        <span v-if="lapsed.email" class="muted">{{ lapsed.email }}</span>
        <button class="primary" @click="connect">Reconnect</button>
      </template>
      <button v-else class="primary" @click="connect"><FontAwesomeIcon :icon="faCloud" /> Google Drive</button>
    </template>
    <template v-else>
      <span v-if="!documentFile && news" role="status">{{ news }}</span>
      <button v-if="moved && documentFile && editable && !printing" title="Another tab is editing this Breakdown" @click="emit('edit')">
        <FontAwesomeIcon :icon="faPen" /> Edit here
      </button>
      <template v-if="!documentFile && !opening && !managing">
        <button class="primary" @click="emit('authorize')"><FontAwesomeIcon :icon="faKey" /> Authorize Breakdown{{ link.video ? ' and Video' : '' }}</button>
        <span v-if="link.video" class="hint">If Google shows both files, select both. On a computer, hold Ctrl or ⌘ for the second one.</span>
        <span class="hint">New shares can take time to appear. Try again later or check access in Drive.</span>
        <button class="quiet" @click="emit('retry')"><FontAwesomeIcon :icon="faRotateRight" /> Retry</button>
        <button class="quiet" @click="emit('authorize', true)"><FontAwesomeIcon :icon="faFolderOpen" /> Browse Drive</button>
      </template>
      <SaveStatus v-if="saveState && (!shown || bare)" :state="saveState.state">{{ saveState.text }}</SaveStatus>
      <button v-if="leftBehind" :disabled="deciding || opening" @click="emit('recover')">Recover or abandon…</button>
      <button v-else-if="!conflict && (dirty || unavailableDraft)" :disabled="saving || deciding || opening" @click="emit('discard')">Discard draft</button>
      <button v-if="!saving && !opening && !managing && (status || failure || refreshError)" class="quiet" :disabled="connecting" @click="connect">Reconnect</button>
      <template v-if="documentFile">
        <span v-if="!editable" class="muted"><FontAwesomeIcon :icon="faEye" /> View only</span>
        <div class="doc-actions">
          <button v-if="dirty && !editable" @click="emit('refresh')">Retry access</button>
          <button v-if="editable && !conflict && (mode === 'edit' || dirty)" :class="{ primary: dirty }" :disabled="!dirty || saving || managing" @click="emit('save')">
            <FontAwesomeIcon :icon="faFloppyDisk" /> {{ failure ? 'Retry save' : 'Save changes' }}
          </button>
          <button v-if="!printing" :disabled="dirty || saving || managing || !!absent" @click="emit('share')">
            <FontAwesomeIcon :icon="faShareNodes" /> Share
          </button>
          <button v-if="!printing" :disabled="dirty || saving || managing || !!absent" :title="dirty || absent ? 'Save changes first' : undefined"
            @click="emit('copy')">
            <FontAwesomeIcon :icon="faCopy" /> Save a copy
          </button>
        </div>
      </template>
    </template>
    <template v-if="!documentFile && (!workspace || !opening)">
      <span v-if="!workspace && !lapsed" class="hint">For signed-out viewing, try Drive directly. This app requires sign-in.</span>
      <a class="direct" :href="driveUrl(link.document)" target="_blank" rel="noopener">
        Open Breakdown in Drive <FontAwesomeIcon :icon="faArrowUpRightFromSquare" />
      </a>
    </template>
  </div>
</template>

<style scoped>
.drive-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 24px; max-width: 1260px; margin: auto; font-size: 14px; }
.drive-bar > a:first-child { text-decoration: none; font-weight: 600; margin-right: auto; }
.drive-bar > a:first-child svg { margin-right: 5px; }
.doc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: inherit; }
.recovery { justify-content: center; text-align: center; gap: 8px; text-wrap: balance; }
.recovery > a:first-child { flex-basis: 100%; text-align: left; }
.recovery h2 { flex-basis: 100%; margin: 8vh 0 0; font-size: 22px; }
.recovery h2 svg { display: block; margin: 0 auto 16px; color: var(--accent); font-size: 30px; }
.recovery .primary { margin: 12px auto; min-height: 44px; }
.recovery span, .recovery .direct { flex-basis: 100%; }
/* The back link stays where it is on every page. The rest is a narrow column. */
.recovery .hint, .recovery .message:not(.busy) { margin-inline: max(0px, 50% - 250px); }
.hint { color: var(--muted); }
.direct { display: inline-flex; justify-content: center; align-items: center; gap: 5px; }
.direct svg { font-size: 11px; }
.drive-bar span:empty { display: none; }
@media print {
  .drive-bar { display: none; }
}
@media (max-width: 600px) {
  .drive-bar { padding: 8px 14px; font-size: 13px; gap: 8px; }
  /* Words are enough here, and the buttons fit on one line. */
  .doc-actions { gap: 6px; }
  .doc-actions > button { padding-inline: 9px; }
  .doc-actions > button svg { display: none; }
}
</style>
