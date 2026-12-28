<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppMessage from './AppMessage.vue'
import { askChoice, tell } from '../composables/confirmation'
import { driveSession, type Workspace } from '../composables/drive'
import { getLocalVideo, releaseLocalVideo } from '../composables/localVideos'
import { removeSavedLocal, saveStatus, state } from '../composables/store'
import { children, type DriveFile } from '../lib/drive'
import { saveLocal } from '../lib/driveDocuments'
import { findDestination, type Destination } from '../lib/driveFolders'
import { pathLabel } from '../lib/folders'
import type { Breakdown, DriveReference } from '../lib/types'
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
/** What a `message` that stays says. By default, that the browser copy is still here, and why. */
const outcome = ref<'error' | 'warning'>('warning')
let attempt: AbortController | undefined
onMounted(driveSession.prepare)
onBeforeUnmount(() => attempt?.abort())

/** It can be deleted from its tile, or in another tab, at any point of a save. */
const stored = (breakdown: Breakdown) => state.breakdowns.includes(breakdown)
watch(() => props.breakdown && !stored(props.breakdown), gone => { if (gone && !busy.value) dismiss() })

const quoted = (names: string[]) => names.map(name => '“' + name + '”').join(' and ')

/** Several folders look the same, so say what is in each. */
async function contents(target: Workspace, folder: DriveFile, signal: AbortSignal) {
  const names = (await children(target.drive, folder.id, signal)).map(file => file.name.replace(/\.breakdown$/, ''))
  return !names.length ? 'Nothing in it that this app can see' : names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '')
}

function describe({ path, found, missing, shared }: Destination, title: string, account: string) {
  const place = pathLabel([...found.map(folder => folder.name), ...missing])
  const notes = shared
    ? ['It can’t go into “' + pathLabel(path) + '”, because other people can open “' + shared.name + '” and a new save is private. You can move it there afterwards.']
    : missing.length ? [(missing.length > 1 ? 'The folders ' + quoted(missing) + ' will be created.' : 'The folder ' + quoted(missing) + ' will be created.')
      + ' If you made ' + quoted(missing.slice(0, 1)) + ' in Google Drive yourself, choose it below, because this app can’t see it yet.'] : []
  return ['Save “' + title + '” to “' + place + '” in ' + account + '?', ...notes,
    'The browser copy will be removed only after the save succeeds. Your source video stays on this device.'].join('\n\n')
}

/** Shows where the save goes, until the user agrees. Undefined when it is cancelled. */
async function confirmPlace(target: Workspace, { title, folder: path = [] }: Breakdown, signal: AbortSignal) {
  const account = target.account.emailAddress || target.account.displayName || 'the connected account'
  /** The folders the user picked, by their position in the path. */
  const chosen: (DriveReference | undefined)[] = []
  for (;;) {
    if (path.length) message.value = 'Checking your folders in Drive…'
    const destination = await findDestination(target, path, chosen, signal)
    const { found, missing, several } = destination
    const parent = found.at(-1)!
    const next = found.length - 1
    const choices = several && await Promise.all(several.map(async folder =>
      ({ value: folder.id, label: folder.name, detail: await contents(target, folder, signal) })))
    const answer = await askChoice(choices ? {
      title: 'Which folder?', choices, action: 'Use this folder',
      message: '“' + parent.name + '” in Google Drive has several folders named “' + path[next] + '”. Choose where to save “' + title + '”.',
    } : {
      title: 'Save to Google Drive?', message: describe(destination, title, account), action: 'Save to Drive',
      alternative: missing.length ? 'Choose an existing folder' : undefined,
    }, signal)
    if (!answer) return
    // The dialog is closed by now. Google Picker would be behind it.
    if (answer.alternative) chosen[next] = await target.pickFolder(signal, parent.id)
    else if (several) chosen[next] = several.find(folder => folder.id === answer.choice)
    else return destination
  }
}

/** Without a connection this opens Google's window, so call it directly from the click. */
async function save(original = props.breakdown) {
  if (!original || busy.value || !stored(original)) return
  outcome.value = 'warning'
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
  attempt = new AbortController()
  const signal = AbortSignal.any([attempt.signal, target.signal])
  busy.value = true
  let sending = false
  try {
    const destination = await confirmPlace(target, snapshot, signal)
    message.value = ''
    if (!destination || signal.aborted) return
    if (!stored(original)) return void tell('Not saved to Google Drive', 'This Breakdown was deleted, so it was not saved to Drive.')
    message.value = 'Preparing save…'
    sending = true
    const result = await saveLocal(target, snapshot, file, signal, text => { message.value = text }, destination)
    signal.throwIfAborted()
    target.documents.remember(result.file, result.breakdown)
    // The tiles can miss any folder on the way: made now, by an earlier try, or by hand and just chosen.
    result.folders.forEach((folder, i) => { if (i) target.added(folder, result.folders.slice(0, i)) })
    target.added(result.file, result.folders)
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
    // Cancelled while choosing the folder. Nothing was sent.
    if (!sending && signal.aborted) message.value = ''
    else {
      // The user stopped it, but Drive may have part of it.
      outcome.value = attempt.signal.aborted ? 'warning' : 'error'
      message.value = (cause instanceof UserFacingError ? cause.message : 'Save interrupted. Check Drive and retry.')
      + (stored(original) ? ' Browser copy kept.' : '')
    }
  } finally {
    busy.value = false
  }
}
function dismiss() {
  message.value = ''
  outcome.value = 'warning'
  choosing.value = missingVideo.value = false
}
const tone = computed(() => busy.value ? 'busy' : message.value ? outcome.value
  : connecting.value ? 'busy' : !props.listed && error.value ? 'error' : 'info')
/** There is something to show or decide. */
const active = computed(() => busy.value || choosing.value || !!message.value)
defineExpose({ save, active, busy })
</script>

<template>
  <button :disabled="busy || connecting || saveStatus === 'saving'" @click="save()">Save to Google Drive</button>
  <button v-if="busy" @click="attempt?.abort()">Cancel upload</button>
  <button v-else-if="connecting" @click="cancel">Cancel sign-in</button>
  <button v-else-if="message || (listed && choosing)" @click="dismiss">{{ missingVideo || !message ? 'Cancel' : 'Dismiss' }}</button>
  <AppMessage v-if="message || choosing" class="outcome" :tone="tone" role="status">
    {{ message || (!listed && (error || info)) || (workspace ? 'Connected. Select Save to Google Drive to continue.' : connecting ? 'Connecting…' : 'Connect to Google Drive to continue.') }}
  </AppMessage>
</template>

<style scoped>
/* Under the row of buttons it belongs to. */
.outcome { order: 1; flex-basis: 100%; margin: 0; }
</style>
