<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ask } from '../composables/confirmation'
import { driveSession } from '../composables/drive'
import { driveViewKey, type Mode } from '../composables/driveView'
import { downloadVideo, saveEdits } from '../lib/driveDocuments'
import type { DriveFile } from '../lib/drive'
import type { Breakdown } from '../lib/types'
import { UserFacingError } from '../lib/userFacingError'
import BreakdownWatchView from './BreakdownWatchView.vue'
import BreakdownEditorView from './BreakdownEditorView.vue'
import BreakdownCutView from './BreakdownCutView.vue'

const props = defineProps<{ fileId: string }>()
const { workspace, prepare, connect, connecting, error, info, cancel } = driveSession
prepare()
const screens = { view: BreakdownWatchView, edit: BreakdownEditorView, cut: BreakdownCutView }
const mode = ref<Mode>('view')
const video = shallowRef<{ url: string; name: string }>()
const mediaStatus = ref('')
const mediaFailed = ref(false)
const status = ref('')
const saving = ref(false)
const opening = ref(false)
const plan = ref<Breakdown>()
const documentFile = shallowRef<DriveFile>()
const editable = computed(() => !!documentFile.value?.capabilities?.canEdit)
const saved = ref('')
const dirty = computed(() => !!plan.value && saved.value !== JSON.stringify(plan.value))
const owner = ref('')
const wrongAccount = computed(() => dirty.value && owner.value !== workspace.value?.account.permissionId)
const lifetime = new AbortController()
let position = 0
provide(driveViewKey, {
  get plan() { return plan.value! },
  get editable() { return editable.value },
  get position() { return position },
  video,
  navigate(next, time) {
    if (next !== 'view' && !editable.value) return
    position = time ?? 0
    mode.value = next
  },
})

function release() {
  if (video.value) URL.revokeObjectURL(video.value.url)
  video.value = undefined
}
function confirmLeave() {
  return !dirty.value || ask({
    title: 'Discard unsaved Drive edits?', message: 'Your changes will be lost if you leave without saving.',
    action: 'Discard edits', destructive: true,
  })
}
function warn(event: BeforeUnloadEvent) {
  if (dirty.value) event.preventDefault()
}
window.addEventListener('beforeunload', warn)
onBeforeRouteLeave(confirmLeave)
onBeforeRouteUpdate((to, from) => to.params.fileId === from.params.fileId || confirmLeave())
onBeforeUnmount(() => {
  lifetime.abort()
  release()
  window.removeEventListener('beforeunload', warn)
})

async function loadVideo() {
  const target = workspace.value
  const ref = plan.value?.video
  if (!target || wrongAccount.value || ref?.kind !== 'drive') return
  const signal = AbortSignal.any([target.signal, lifetime.signal])
  mediaStatus.value = 'Preparing video…'
  mediaFailed.value = false
  try {
    const result = await downloadVideo(target.drive, ref, signal, text => {
      if (!signal.aborted) mediaStatus.value = text
    })
    signal.throwIfAborted()
    video.value = { url: URL.createObjectURL(result.data), name: result.name }
    mediaStatus.value = ''
  } catch (cause) {
    if (signal.aborted) return
    mediaStatus.value = cause instanceof UserFacingError ? cause.message : 'Video unavailable. Check your connection.'
    mediaFailed.value = true
  }
}

function display(snapshot: Breakdown) {
  // The editor mutates its model in place. Never hand it the cached object.
  plan.value = structuredClone(snapshot)
  saved.value = JSON.stringify(snapshot)
}

async function open() {
  release()
  if (!dirty.value) {
    owner.value = ''
    plan.value = undefined
    documentFile.value = undefined
    position = 0
  }
  const target = workspace.value
  if (!target || wrongAccount.value) return
  const signal = AbortSignal.any([target.signal, lifetime.signal])
  opening.value = true
  mediaStatus.value = ''
  mediaFailed.value = false
  const cached = target.documents.preview(props.fileId)
  const showCached = cached && !dirty.value
  if (showCached) display(cached)
  status.value = showCached ? 'Checking for updates…' : 'Opening Breakdown…'
  if (showCached && cached.video?.kind === 'drive') status.value += ' Preparing video…'
  documentFile.value = undefined
  mode.value = 'view'
  try {
    const source = target.files.find(item => item.id === props.fileId)
    const result = await target.documents.read(source ?? { id: props.fileId })
    signal.throwIfAborted()
    if (!dirty.value && result.plan !== cached) display(result.plan)
    owner.value = target.account.permissionId
    documentFile.value = result.file
    status.value = ''
    void loadVideo()
  } catch (cause) {
    if (!signal.aborted) status.value = cause instanceof UserFacingError ? cause.message : 'Could not open this Breakdown. Check Drive access.'
  } finally {
    if (!signal.aborted) opening.value = false
  }
}
watch(workspace, open, { immediate: true })

async function save() {
  const target = workspace.value
  if (!target || wrongAccount.value || !documentFile.value || !editable.value || !dirty.value || saving.value) return
  const signal = AbortSignal.any([target.signal, lifetime.signal])
  const revision = JSON.stringify(plan.value)
  saving.value = true
  status.value = 'Saving…'
  try {
    const snapshot = JSON.parse(revision)
    const file = await saveEdits(target.drive, documentFile.value, snapshot, signal)
    signal.throwIfAborted()
    target.documents.remember(file, snapshot)
    saved.value = revision
    status.value = ''
  } catch (cause) {
    if (!signal.aborted) status.value = cause instanceof UserFacingError ? cause.message : 'Save unconfirmed. Check Drive and retry.'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="drive-bar panel">
    <RouterLink to="/">All Breakdowns</RouterLink>
    <template v-if="!workspace || wrongAccount">
      <span role="status">{{ error || info || (wrongAccount ? 'Reconnect the original account to recover edits.' : 'Connect to open this Drive Breakdown.') }}</span>
      <button v-if="connecting" @click="cancel">Cancel sign-in</button>
      <button v-else @click="connect">Open from Google Drive</button>
    </template>
    <template v-else>
      <span role="status">{{ status }}</span>
      <button v-if="!documentFile && !opening" @click="open">Retry</button>
      <button v-if="!saving && !opening && (status || mediaFailed)" :disabled="connecting" @click="connect">Reconnect</button>
      <span v-if="error" role="alert">{{ error }}</span>
      <template v-if="documentFile">
        <span>{{ editable ? 'Google Drive' : 'Google Drive · View only' }}</span>
        <strong v-if="dirty">Unsaved edits</strong>
        <button v-if="editable" class="primary" :disabled="!dirty || saving" @click="save">Save changes</button>
        <span role="status">{{ mediaStatus }}</span>
        <button v-if="mediaFailed" @click="loadVideo">Retry video</button>
      </template>
    </template>
  </div>
  <component :is="screens[mode]" v-if="workspace && !wrongAccount && (documentFile || (opening && !dirty)) && plan" :id="fileId" />
</template>

<style scoped>
.drive-bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px; padding: 10px 16px; }
</style>
