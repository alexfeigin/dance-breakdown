<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ask } from '../composables/confirmation'
import { driveSession } from '../composables/drive'
import { getLocalVideo, releaseLocalVideo } from '../composables/localVideos'
import { flash } from '../composables/flash'
import { removeSavedLocal, saveStatus, state } from '../composables/store'
import type { DriveFile } from '../lib/drive'
import { saveLocal } from '../lib/driveDocuments'
import type { Breakdown } from '../lib/types'
import { UserFacingError } from '../lib/userFacingError'

const props = defineProps<{
  breakdown?: Breakdown
  /** On the list page, started from a tile's menu. Otherwise it is part of the editor. */
  listed?: boolean
  /** Not an event: removing the browser copy closes its editor, and Vue drops events from a closed component. */
  saved: (file: DriveFile) => unknown
}>()
const { workspace, connecting, error, info, connect, cancel } = driveSession
const busy = ref(false)
const message = ref('')
const choosing = ref(false)
const missingVideo = ref(false)
let attempt: AbortController | undefined
onMounted(driveSession.prepare)
onBeforeUnmount(() => attempt?.abort())

/** It can be deleted from its tile, or in another tab, at any point of a save. */
const stored = (breakdown: Breakdown) => state.breakdowns.includes(breakdown)
watch(() => props.breakdown && !stored(props.breakdown), gone => { if (gone && !busy.value) dismiss() })

/** Without a connection this opens Google's window, so call it directly from the click. */
async function save(original = props.breakdown) {
  if (!original || busy.value || !stored(original)) return
  const target = workspace.value
  if (!target) {
    message.value = ''
    missingVideo.value = false
    choosing.value = true
    await connect()
    if (!workspace.value && !info.value && !error.value) choosing.value = false
    return
  }
  choosing.value = false
  const { saved } = props
  const snapshot: Breakdown = JSON.parse(JSON.stringify(original))
  const file = getLocalVideo(original.id)?.file
  if (snapshot.video?.kind === 'local' && !file) {
    missingVideo.value = true
    message.value = props.listed ? 'Open this Breakdown and re-open its video first, so the video is saved too.'
      : 'Re-open video below to include your video, or cancel.'
    return
  }
  missingVideo.value = false
  message.value = ''
  const account = target.account.emailAddress || target.account.displayName || 'the connected account'
  if (!await ask({
    title: 'Save to Google Drive?',
    message: 'Save “' + snapshot.title + '” to ' + account + '? The browser copy will be removed only after the save succeeds. Your source video stays on this device.',
    action: 'Save to Drive',
  }, target.signal) || target.signal.aborted) return
  if (!stored(original)) return flash('This Breakdown was deleted, so it was not saved to Drive.', 8000)
  attempt = new AbortController()
  const signal = AbortSignal.any([attempt.signal, target.signal])
  busy.value = true
  message.value = 'Preparing save…'
  try {
    const result = await saveLocal(target, snapshot, file, signal, text => { message.value = text })
    signal.throwIfAborted()
    target.documents.remember(result.file, result.plan)
    target.added(result.file)
    const removed = await removeSavedLocal(original, snapshot, () =>
      !signal.aborted && target === workspace.value && file === getLocalVideo(original.id)?.file)
    // A copy deleted elsewhere during the upload needs no removal.
    if (!removed && stored(original)) {
      message.value = 'Saved to Drive. The browser copy was kept because it changed or storage could not be verified. '
        + 'Saving changes from this browser copy creates a new Drive document.'
      return
    }
    releaseLocalVideo(original.id)
    message.value = ''
    await saved(result.file)
  } catch (cause) {
    message.value = (cause instanceof UserFacingError ? cause.message : 'Save interrupted. Check Drive and retry.')
      + (stored(original) ? ' Browser copy kept.' : '')
  } finally {
    busy.value = false
  }
}
function dismiss() {
  message.value = ''
  choosing.value = missingVideo.value = false
}
/** There is something to show or decide. */
const active = computed(() => busy.value || choosing.value || !!message.value)
defineExpose({ save, active, busy })
</script>

<template>
  <button :disabled="busy || connecting || saveStatus === 'saving'" @click="save()">Save to Google Drive</button>
  <button v-if="busy" @click="attempt?.abort()">Cancel upload</button>
  <button v-else-if="connecting" @click="cancel">Cancel sign-in</button>
  <button v-else-if="message || (listed && choosing)" @click="dismiss">{{ missingVideo || !message ? 'Cancel' : 'Dismiss' }}</button>
  <span v-if="message || choosing" role="status">
    {{ message || (!listed && (error || info)) || (workspace ? 'Connected. Select Save to Google Drive to continue.' : connecting ? 'Connecting…' : 'Connect to Google Drive to continue.') }}
  </span>
</template>
