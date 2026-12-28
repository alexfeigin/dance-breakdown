<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRouter, type RouteLocationRaw } from 'vue-router'
import AppMessage from './AppMessage.vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCircleCheck, faCopy, faDownload, faRotateRight, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import { tell } from '../composables/confirmation'
import { flash } from '../composables/flash'
import { saveLocally } from '../composables/localCopy'
import { getLocalVideo } from '../composables/localVideos'
import { routeKey } from '../composables/store'
import { downloadUrl } from '../lib/browser'
import type { DriveFile } from '../lib/drive'
import { CopySourceChanged, copyToDrive, EarlierCopyFound, readCopySource, restriction, type CopySource, type VideoChoice } from '../lib/driveCopy'
import type { VideoKeys } from '../lib/driveLibrary'
import { UserFacingError } from '../lib/userFacingError'
import { BrowserStorageFull } from '../lib/videoCache'
import { fileSize } from '../lib/videoSize'

const props = defineProps<{ workspace: Workspace; document: DriveFile; videoKeys: VideoKeys; persist: boolean }>()
const emit = defineEmits<{ close: [] }>()
const router = useRouter()
// The dialog closes when the grant ends. Keep the workspace it started with.
const target = props.workspace
const account = target.account.emailAddress || target.account.displayName || 'the connected account'
const lifetime = new AbortController()
let attempt: AbortController | undefined
let mounted = true

const dialog = ref<HTMLDialogElement>()
const source = shallowRef<CopySource>()
const destination = ref<'drive' | 'local'>('drive')
const choice = ref<VideoChoice>()
const busy = ref(false)
const status = ref('')
const problem = ref('')
/** The user stopped the copy, so `problem` isn't an error. */
const halted = ref(false)
const persist = ref(props.persist)
const done = shallowRef<{ message: string; route: RouteLocationRaw; localId?: string }>()

const hasVideo = computed(() => source.value?.breakdown.video?.kind === 'drive')
const driveDenied = computed(() => source.value && restriction(source.value, 'drive'))
const size = computed(() => source.value?.video?.size ? fileSize(Number(source.value.video.size)) : '')
const sized = (label: string) => size.value ? label + ' (' + size.value + ')' : label

const choices = computed(() => {
  const current = source.value
  if (!current) return []
  const options: { value: VideoChoice; label: string; detail: string }[] = destination.value === 'drive' ? [
    { value: 'reuse', label: 'Use the original Video', detail: 'Uses no extra storage. ' + (current.video?.ownedByMe
      ? 'Both Breakdowns depend on this one recording.'
      : 'It belongs to someone else. Your copy loses the Video if they delete it or remove your access.') },
    { value: 'copy', label: sized('Copy the Video too'),
      detail: 'Uses ' + size.value + ' of Drive storage in ' + account + '. Your copy won’t depend on the original.' },
  ] : [
    { value: 'download', label: sized('Download the Video'),
      detail: 'Plays here now and is saved to your downloads, so you can re-open it after a reload.' },
  ]
  options.push({ value: 'none', label: 'Save without the Video', detail: 'Keeps the notes and Cuts.' })
  return options.map(option => ({ ...option, denied: restriction(current, option.value) }))
})

/** Preselect only what keeps the Video. Going without it is always the user's decision. */
function choose(to: 'drive' | 'local') {
  destination.value = to
  choice.value = choices.value.find(option => option.value !== 'none' && !option.denied)?.value
}
const ready = computed(() => !!source.value && !(destination.value === 'drive' && driveDenied.value) && (!hasVideo.value || !!choice.value))

let reviewed = false
/** Suggest choices once. After that, only the user changes them: one that is no longer allowed is cleared. */
function review(next: CopySource) {
  source.value = next
  if (!reviewed) choose(driveDenied.value ? 'local' : 'drive')
  else if (choices.value.find(option => option.value === choice.value)?.denied) choice.value = undefined
  reviewed = true
}

async function load() {
  busy.value = true
  problem.value = ''
  halted.value = false
  status.value = 'Checking Drive…'
  const signal = AbortSignal.any([target.signal, lifetime.signal])
  try {
    review(await readCopySource(target.drive, props.document, signal, source.value, props.videoKeys))
  } catch (cause) {
    if (signal.aborted) return
    source.value = undefined
    problem.value = cause instanceof UserFacingError ? cause.message : 'Could not check this Breakdown. Check your connection.'
  } finally {
    busy.value = false
    status.value = ''
  }
}

async function save() {
  const from = source.value
  if (!from || !ready.value || busy.value) return
  const policy = hasVideo.value ? choice.value! : 'none'
  attempt = new AbortController()
  const { signal } = attempt
  const report = (text: string) => { status.value = text }
  busy.value = true
  problem.value = ''
  halted.value = false
  try {
    if (destination.value === 'drive') {
      const { file, breakdown, videoElsewhere } = await copyToDrive(target, from, policy, signal, report)
      if (!target.signal.aborted) {
        target.documents.remember(file, breakdown)
        target.added(file)
      }
      const shared = policy === 'reuse' && !from.video?.ownedByMe
      finish({
        message: 'Copy saved to ' + account + '.' + (shared ? ' It still depends on someone else’s Video.'
          : policy === 'copy' ? ' Its own Video is in ' + (videoElsewhere ? 'another folder in your Drive.' : 'your Videos folder.') : ''),
        route: { name: 'drive', params: { fileId: file.id } },
      })
    } else {
      const copy = await saveLocally(target, from, policy, signal, report, persist.value)
      const video = getLocalVideo(copy.id)
      if (video) downloadUrl(video.name, video.url)
      finish({
        message: 'Copy saved in this browser.' + (video
          ? ' The Video was sent to your downloads. Keep that file: after a reload you’ll need to re-open it.' : ''),
        route: { name: 'breakdown', params: { id: routeKey(copy) } }, localId: video ? copy.id : undefined,
      })
    }
  } catch (cause) {
    fail(cause, signal.aborted)
  } finally {
    attempt = undefined
    busy.value = false
    status.value = ''
  }
}

function finish(result: NonNullable<typeof done.value>) {
  done.value = result
  if (!mounted) flash(result.message, 8000)
}

function fail(cause: unknown, stopped: boolean) {
  if (cause instanceof CopySourceChanged) review(cause.current)
  if (cause instanceof EarlierCopyFound && cause.inLibrary && !target.signal.aborted) target.added(cause.file)
  if (cause instanceof BrowserStorageFull) persist.value = false
  const known = cause instanceof UserFacingError
  if (destination.value === 'drive') {
    problem.value = known ? cause.message : (stopped || target.signal.aborted ? 'Copy stopped.' : 'Copy not confirmed.')
      + ' Drive may have finished part of it. Retry to continue the same copy.'
  } else problem.value = known ? cause.message : (stopped || target.signal.aborted ? 'Copy stopped.' : 'Copy failed. Check your connection and retry.') + ' Nothing was saved.'
  halted.value = stopped
  if (!mounted) void tell(stopped ? 'Copy stopped' : 'Couldn’t save the copy', problem.value)
}

function downloadAgain() {
  const video = done.value?.localId && getLocalVideo(done.value.localId)
  if (video) downloadUrl(video.name, video.url)
}

function openCopy() {
  if (done.value) void router.push(done.value.route)
}

/** Leaving a running copy first stops it, so its outcome stays readable here. */
function dismiss() {
  if (attempt) attempt.abort()
  else emit('close')
}

onMounted(() => {
  dialog.value?.showModal()
  void load()
})
onBeforeUnmount(() => {
  mounted = false
  lifetime.abort()
  attempt?.abort()
  dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="save-copy" @cancel.prevent="dismiss" @keydown.stop>
    <header>
      <h2 id="save-copy"><FontAwesomeIcon :icon="done ? faCircleCheck : faCopy" /> {{ done ? 'Copy saved' : 'Save a copy' }}</h2>
      <button class="quiet icon-only" aria-label="Close" @click="dismiss"><FontAwesomeIcon :icon="faXmark" /></button>
    </header>

    <template v-if="done">
      <p role="status">{{ done.message }}</p>
      <div class="dialog-actions">
        <button v-if="done.localId" class="quiet" @click="downloadAgain"><FontAwesomeIcon :icon="faDownload" /> Download Video again</button>
        <button class="primary" @click="openCopy">Open copy</button>
      </div>
    </template>

    <template v-else>
      <p>Your copy is private and separate. The original stays as it is.</p>
      <form v-if="source" @submit.prevent="save">
        <fieldset class="choices" :disabled="busy">
          <legend>Save to</legend>
          <label>
            <input type="radio" name="destination" :checked="destination === 'drive'" :disabled="!!driveDenied" @change="choose('drive')" />
            <span>My Drive<small>{{ driveDenied || 'In “' + target.breakdowns.name + '”, ' + account }}</small></span>
          </label>
          <label>
            <input type="radio" name="destination" :checked="destination === 'local'" @change="choose('local')" />
            <span>This browser<small>Works without an account, on this device only.</small></span>
          </label>
        </fieldset>
        <fieldset v-if="hasVideo" class="choices" :disabled="busy">
          <legend>Video</legend>
          <label v-for="option in choices" :key="option.value">
            <input v-model="choice" type="radio" name="video" :value="option.value" :disabled="!!option.denied" />
            <span>{{ option.label }}<small>{{ option.denied || option.detail }}</small></span>
          </label>
        </fieldset>
      </form>
      <AppMessage v-if="problem" :tone="halted ? 'warning' : 'error'">{{ problem }}</AppMessage>
      <AppMessage v-if="status" tone="busy">{{ status }}</AppMessage>
      <div class="dialog-actions">
        <button v-if="!busy && (problem || source?.problem)" class="quiet" @click="load">
          <FontAwesomeIcon :icon="faRotateRight" /> Check again
        </button>
        <button @click="dismiss">Cancel</button>
        <button v-if="source" class="primary" :disabled="busy || !ready" @click="save">
          {{ destination === 'drive' ? 'Save a copy to my Drive' : persist ? 'Save locally' : 'Save locally without caching' }}
        </button>
      </div>
    </template>
  </dialog>
</template>

<style scoped>
dialog { width: min(500px, 94vw); }
legend { font-weight: 650; font-size: 13px; color: var(--muted); padding: 0; margin-bottom: 4px; }
</style>
