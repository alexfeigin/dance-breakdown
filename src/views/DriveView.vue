<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, shallowRef, watch } from 'vue'
import { useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ask } from '../composables/confirmation'
import { driveSession } from '../composables/drive'
import { driveViewKey, type Mode } from '../composables/driveView'
import { downloadVideo, saveEdits } from '../lib/driveDocuments'
import type { DriveFile } from '../lib/drive'
import { flash } from '../composables/flash'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowLeft, faFloppyDisk } from '@fortawesome/free-solid-svg-icons'
import DriveVideoDialog from '../components/DriveVideoDialog.vue'
import { changeVideo, deleteDocument, offerVideoTrash, VideoCleanupError } from '../lib/driveLibrary'
import type { Breakdown, DriveReference } from '../lib/types'
import { UserFacingError } from '../lib/userFacingError'
import BreakdownWatchView from './BreakdownWatchView.vue'
import BreakdownEditorView from './BreakdownEditorView.vue'
import BreakdownCutView from './BreakdownCutView.vue'

const router = useRouter()
const props = defineProps<{ fileId: string }>()
const { workspace, prepare, connect, connecting, error, info, cancel } = driveSession
prepare()
const screens = { view: BreakdownWatchView, edit: BreakdownEditorView, cut: BreakdownCutView }
const mode = ref<Mode>('view')
const video = shallowRef<{ url: string; name: string }>()
const mediaStatus = ref('')
const mediaFailed = ref(false)
const status = ref('')
const choosing = ref(false)
const videoRevision = ref(0)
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
  get canDelete() { return !!documentFile.value?.capabilities?.canTrash },
  get needsSave() { return dirty.value || saving.value },
  chooseVideo() { choosing.value = true },
  deleteDocument() { void manage('delete') },
  get position() { return position },
  video,
  navigate(next, time) {
    if (next !== 'view' && !editable.value) return
    position = time ?? 0
    choosing.value = false
    mode.value = next
  },
})

let playback: AbortController | undefined
function release() {
  playback?.abort()
  mediaFailed.value = false
  mediaStatus.value = ''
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
  playback?.abort()
  playback = new AbortController()
  const signal = AbortSignal.any([target.signal, lifetime.signal, playback.signal])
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
  choosing.value = false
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
  const recent = router.currentRoute.value.query.from === 'recent'
  const cached = !recent && target.documents.preview(props.fileId)
  const showCached = cached && !dirty.value
  if (showCached) display(cached)
  status.value = showCached ? 'Checking for updates…' : 'Opening Breakdown…'
  if (showCached && cached.video?.kind === 'drive') status.value += ' Preparing video…'
  documentFile.value = undefined
  mode.value = 'view'
  try {
    const source = target.known.get(props.fileId) ?? target.files.find(item => item.id === props.fileId)
    const result = await target.documents.read(source ?? { id: props.fileId }, recent)
    signal.throwIfAborted()
    if (!dirty.value && result.plan !== cached) display(result.plan)
    target.opened(result.file)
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
    documentFile.value = file
    saved.value = revision
    status.value = ''
  } catch (cause) {
    if (!signal.aborted) status.value = cause instanceof UserFacingError ? cause.message : 'Save unconfirmed. Check Drive and retry.'
  } finally {
    saving.value = false
  }
}

function fileSize(bytes: number) {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const
  const step = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(bytes) / 3)))
  return new Intl.NumberFormat(undefined, { style: 'unit', unit: units[step], unitDisplay: step ? 'short' : 'long', maximumFractionDigits: step > 1 ? 1 : 0 })
    .format(bytes / 1000 ** step)
}

const managing = ref(false)
const linked = computed(() => plan.value?.video?.kind === 'drive' ? plan.value.video : undefined)
const driveLink = computed(() => {
  const ref = linked.value
  if (!ref) return
  const url = new URL('https://drive.google.com/open')
  url.searchParams.set('id', ref.id)
  if (ref.resourceKey) url.searchParams.set('resourcekey', ref.resourceKey)
  return url.href
})

async function authorizeVideo() {
  const target = workspace.value
  const id = linked.value?.id
  if (!target || !id || managing.value) return
  managing.value = true
  try {
    if (await target.pick(lifetime.signal, id) && !target.signal.aborted) await loadVideo()
  } catch (cause) {
    if (!target.signal.aborted) status.value = cause instanceof UserFacingError ? cause.message : 'Picker failed. Retry video.'
  } finally {
    managing.value = false
  }
}

async function manage(action: DriveReference | File | 'picker' | 'delete' | null) {
  const target = workspace.value
  const file = documentFile.value
  if (!target || !file || !editable.value || dirty.value || saving.value || managing.value || wrongAccount.value) return
  const signal = AbortSignal.any([target.signal, lifetime.signal])
  const original: Breakdown = JSON.parse(saved.value)
  const old = original.video
  const deleting = action === 'delete'
  managing.value = true
  choosing.value = false
  status.value = ''
  try {
    if (action === 'picker') {
      const choice = await target.pick(signal)
      if (!choice) return
      action = choice
    }
    const label = deleting ? 'Delete Breakdown' : action ? 'Save video' : 'Detach video'
    const description = deleting ? 'Move “' + file.name + '” to Drive trash?'
      : 'Save this change to “' + file.name + '”? Cuts and notes stay in place. Video access is unchanged.'
    if (!await ask({ title: label + '?', message: description, action: label, destructive: deleting }, signal)) return
    status.value = 'Updating Breakdown…'
    if (action === 'delete') {
      await deleteDocument(target.drive, file, signal)
      signal.throwIfAborted()
      target.removed(file.id)
      documentFile.value = undefined
      plan.value = undefined
      release()
    } else {
      const result = await changeVideo(target, file, original, action, signal, text => {
        if (!signal.aborted) status.value = text
      })
      signal.throwIfAborted()
      target.documents.remember(result.file, result.plan)
      documentFile.value = result.file
      release()
      position = 0
      videoRevision.value++
      display(result.plan)
      void loadVideo()
    }
    const completed = deleting ? 'Breakdown moved to trash.' : 'Video change saved.'
    status.value = completed
    if (old?.kind === 'drive' && linked.value?.id !== old.id) {
      status.value = completed + ' Checking other references…'
      try {
        await offerVideoTrash(target, target.known, old, signal, video => ask({
          title: 'Keep the previous video?',
          message: '“' + video.name + '” (' + fileSize(Number(video.size)) + '). No other use found in visible files. '
            + 'Others may still rely on this video outside the visible workspace, including exported Breakdown files. '
            + 'Moving it to trash can break their playback.',
          cancelLabel: 'Keep video', action: 'Move to trash', destructive: true,
        }, signal))
        signal.throwIfAborted()
        status.value = completed
      } catch (cause) {
        if (signal.aborted) return
        status.value = completed + ' ' + (cause instanceof VideoCleanupError
          ? cause.message : 'Could not check all video references. Video kept.')
      }
    }
    if (!deleting && status.value === completed) {
      status.value = ''
      flash(completed)
    }
    if (deleting && !signal.aborted) {
      flash(status.value, 8000)
      await router.replace('/')
    }
  } catch (cause) {
    if (!signal.aborted) status.value = cause instanceof UserFacingError ? cause.message : 'Change unconfirmed. Check Drive before retrying.'
  } finally {
    managing.value = false
  }
}
</script>

<template>
  <div class="drive-bar">
    <RouterLink to="/"><FontAwesomeIcon :icon="faArrowLeft" /> All Breakdowns</RouterLink>
    <template v-if="!workspace || wrongAccount">
      <span role="status">{{ error || info || (wrongAccount ? 'Reconnect the original account to recover edits.' : 'Connect to open this Drive Breakdown.') }}</span>
      <button v-if="connecting" @click="cancel">Cancel sign-in</button>
      <button v-else @click="connect">Open from Google Drive</button>
    </template>
    <template v-else>
      <span role="status">{{ status }}</span>
      <button v-if="!documentFile && !opening && !managing" @click="open">Retry</button>
      <button v-if="!saving && !opening && !managing && (status || mediaFailed)" :disabled="connecting" @click="connect">Reconnect</button>
      <span v-if="error" role="alert">{{ error }}</span>
      <template v-if="documentFile">
        <span v-if="!editable" class="muted">View only</span>
        <strong v-if="dirty">Unsaved edits</strong>
        <button v-if="editable && (mode === 'edit' || dirty)" :class="{ primary: dirty }" :disabled="!dirty || saving || managing" @click="save">
          <FontAwesomeIcon :icon="faFloppyDisk" /> Save changes
        </button>
        <span role="status">{{ mediaStatus }}</span>
        <button v-if="mediaFailed" :disabled="managing" @click="loadVideo">Retry video</button>
        <template v-if="linked && mediaFailed">
          <a :href="driveLink" target="_blank" rel="noopener">Open linked video in Drive to request access</a>
          <button :disabled="managing" @click="authorizeVideo">Authorize linked video</button>
        </template>
      </template>
    </template>
  </div>
  <DriveVideoDialog v-if="choosing && workspace && editable && !dirty && !wrongAccount"
    :workspace="workspace" :replacing="!!plan?.video" @cancel="choosing = false" @choose="manage" />
  <div :inert="managing" style="display: contents">
    <component :is="screens[mode]" :key="videoRevision" v-if="workspace && !wrongAccount && (documentFile || (opening && !dirty)) && plan" :id="fileId" />
  </div>
</template>

<style scoped>
.drive-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 24px; max-width: 1260px; margin: auto; font-size: 14px; }
.drive-bar a:first-child { text-decoration: none; font-weight: 600; margin-right: auto; }
.drive-bar a svg { margin-right: 5px; }
.drive-bar span:empty { display: none; }
@media (max-width: 600px) {
  .drive-bar { padding: 8px 14px; }
  .drive-bar strong { order: 1; font-size: 12px; }
}
</style>
