<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ask } from '../composables/confirmation'
import { driveSession } from '../composables/drive'
import { getLocalVideo, releaseLocalVideo } from '../composables/localVideos'
import { removeSavedLocal, saveStatus } from '../composables/store'
import { saveLocal } from '../lib/driveDocuments'
import type { Breakdown } from '../lib/types'
import { UserFacingError } from '../lib/userFacingError'

const props = defineProps<{ breakdown: Breakdown }>()
const router = useRouter()
const { workspace, connecting, error, info, connect, cancel } = driveSession
const busy = ref(false)
const message = ref('')
const choosing = ref(false)
const missingVideo = ref(false)
let attempt: AbortController | undefined
onMounted(driveSession.prepare)
onBeforeUnmount(() => attempt?.abort())

async function save() {
  const target = workspace.value
  if (!target) {
    message.value = ''
    choosing.value = true
    await connect()
    if (!workspace.value && !info.value && !error.value) choosing.value = false
    return
  }
  choosing.value = false
  const original = props.breakdown
  const snapshot: Breakdown = JSON.parse(JSON.stringify(original))
  const file = getLocalVideo(original.id)?.file
  if (snapshot.video?.kind === 'local' && !file) {
    missingVideo.value = true
    message.value = 'Re-open video below to include your video, or cancel.'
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
    if (!removed) {
      message.value = 'Saved to Drive. The browser copy was kept because it changed or storage could not be verified. '
        + 'Saving changes from this browser copy creates a new Drive document.'
      return
    }
    releaseLocalVideo(original.id)
    await router.replace({ name: 'drive', params: { fileId: result.file.id } })
  } catch (cause) {
    message.value = (cause instanceof UserFacingError ? cause.message : 'Save interrupted. Check Drive and retry.')
      + ' Browser copy kept.'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button :disabled="busy || connecting || saveStatus === 'saving'" @click="save">Save to Google Drive</button>
  <button v-if="busy" @click="attempt?.abort()">Cancel upload</button>
  <button v-else-if="connecting" @click="cancel">Cancel sign-in</button>
  <button v-else-if="message" @click="message = ''">{{ missingVideo ? 'Cancel' : 'Dismiss' }}</button>
  <span v-if="message || choosing" role="status">
    {{ message || error || info || (workspace ? 'Connected. Select Save to Google Drive to continue.' : 'Connecting…') }}
  </span>
</template>
