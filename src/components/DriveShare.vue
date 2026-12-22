<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import type { Workspace } from '../composables/drive'
import { DriveError, type DriveFile } from '../lib/drive'
import type { DriveReference } from '../lib/types'
import { InvitationRejected, type Permission } from '../lib/fileTransfers'
import { access, appUrl, changeRole, driveUrl, grantAtLeast, inheritedOnly, manageable, recipient, share, transferable, type Access } from '../lib/driveSharing'
import { UserFacingError } from '../lib/userFacingError'

const props = defineProps<{ workspace: Workspace; document: DriveFile; video?: DriveReference; replacement: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { drive } = props.workspace
const lifetime = new AbortController()
const signal = AbortSignal.any([props.workspace.signal, lifetime.signal])
const dialog = ref<HTMLDialogElement>()
const link = ref<HTMLInputElement>()
const doc = shallowRef<Access>()
const recording = shallowRef<Access>()
const sections = computed(() => [doc.value, recording.value].filter((entry): entry is Access => !!entry))
const email = ref('')
const role = ref<'reader' | 'writer'>('reader')
const busy = ref(false)
const result = ref('')
const warning = ref('')
const includeVideo = ref(true)
let displayedVideo = props.video?.id
const canShareVideo = computed(() => recording.value?.file.capabilities?.canShare)
const labels: Record<string, string> = { reader: 'Viewer', commenter: 'Commenter', writer: 'Editor', owner: 'Owner' }

async function load() {
  doc.value = recording.value = undefined
  warning.value = ''
  // Read the latest saved reference without replacing the editor's draft.
  const { file, plan } = await props.workspace.documents.read(props.document, true)
  signal.throwIfAborted()
  if (!file.sha256Checksum) throw new DriveError('Cannot verify the Breakdown revision. Check access in Drive.')
  doc.value = { file, permissions: await drive.permissions(file, signal) }
  const linked = plan.video?.kind === 'drive' ? plan.video : undefined
  if (linked?.id !== displayedVideo) {
    displayedVideo = linked?.id
    includeVideo.value = false
    warning.value = 'The recording changed in Drive. Review it before sharing.'
  }
  if (!linked) return
  try {
    const video = await access(drive, linked, signal)
    if (!video.file.mimeType.startsWith('video/')) throw new DriveError('Invalid video.')
    recording.value = video
  } catch {
    signal.throwIfAborted()
  }
  if (!canShareVideo.value) warning.value = 'Video sharing unavailable. You can share only the Breakdown. The recipient may need to request video access.'
}

async function run(action?: () => Promise<string>) {
  if (busy.value) return
  busy.value = true
  result.value = ''
  if (action) {
    try { result.value = await action() }
    catch (error) {
      result.value = error instanceof InvitationRejected ? error.message
        : (error instanceof UserFacingError ? error.message + ' ' : '') + 'Change unconfirmed. Check access before retrying.'
    }
  }
  try { if (!signal.aborted) await load() }
  catch (error) {
    result.value += ' ' + (error instanceof UserFacingError ? error.message : 'Unable to check permissions. Retry or open Drive.')
  } finally { busy.value = false }
}

function invite() {
  const file = doc.value?.file
  const video = includeVideo.value && canShareVideo.value ? recording.value?.file : undefined
  if (!file || !email.value.trim()) return
  void run(() => share(drive, file, video, email.value.trim(), role.value, signal))
}

function manage(file: DriveFile, permission: Permission, next?: 'reader' | 'writer') {
  void run(async () => {
    await changeRole(drive, file, permission, next, signal)
    return file.name + ': ' + (next ? 'Role changed.' : 'Grant removed.') + ' Other files unchanged.'
  })
}

function offerVideo(p: Permission) {
  const video = recording.value?.file
  const address = p.emailAddress
  const document = doc.value?.file
  if (!document || !video || !address) return
  void run(async () => {
    const live = await access(drive, document, signal)
    if (live.file.sha256Checksum !== document.sha256Checksum ||
      !live.permissions.some(item => item.id === p.id && item.emailAddress === address && transferable(item))) {
      throw new DriveError('Recipient or Breakdown changed.')
    }
    return 'Video: ' + await grantAtLeast(drive, video, address, 'reader', signal) + '.'
  })
}

async function copy() {
  if (!link.value) return
  link.value.select()
  try {
    await navigator.clipboard.writeText(link.value.value)
    result.value = 'App link copied. Access unchanged.'
  } catch { result.value = 'Copy the selected link manually.' }
}

onMounted(() => {
  dialog.value?.showModal()
  void run()
})
onBeforeUnmount(() => {
  lifetime.abort()
  dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="sharing" @cancel.prevent="emit('close')" @keydown.stop>
    <header>
      <h2 id="sharing">{{ replacement ? 'Share the new video?' : 'Share Breakdown' }}</h2>
      <button @click="emit('close')">Close</button>
    </header>
    <p v-if="replacement && !result">Video access is unchanged. Choose who should see the new recording below.</p>
    <p v-if="busy" role="status">Checking Drive…</p>
    <p v-if="result" role="status">{{ result }}</p>
    <p v-if="warning" role="alert">{{ warning }}</p>
    <template v-if="doc">
      <div class="row">
        <input ref="link" readonly aria-label="App link" :value="appUrl(doc.file)" />
        <button :disabled="busy" @click="copy">Copy app link</button>
      </div>
      <p>Send the link after sharing. Drive sends no email. Opening in the app requires Google sign-in.</p>
      <form v-if="doc.file.capabilities?.canShare" @submit.prevent="invite">
        <div class="row">
          <input v-model="email" type="email" aria-label="Recipient email" placeholder="Recipient email" required :disabled="busy" />
          <select v-model="role" aria-label="Breakdown role" :disabled="busy">
            <option value="reader">Viewer</option>
            <option value="writer">Editor</option>
          </select>
        </div>
        <label v-if="canShareVideo"><input v-model="includeVideo" type="checkbox" :disabled="busy" /> Include “{{ recording?.file.name }}” as Viewer</label>
        <button class="primary" :disabled="busy">{{ includeVideo && canShareVideo ? 'Share both files' : 'Share Breakdown only' }}</button>
      </form>
      <p v-else>You can copy the link. Ask the owner to change Breakdown access.</p>
      <section v-for="entry in sections" :key="entry.file.id">
        <strong>{{ entry === doc ? 'Breakdown' : 'Video' }} · <a :href="driveUrl(entry.file)" target="_blank" rel="noopener">{{ entry.file.name }}</a></strong>
        <div v-for="p in entry.permissions" :key="p.id" class="grant">
          <span>{{ recipient(p) }} · {{ labels[p.role] || p.role }}</span>
          <small v-if="inheritedOnly(p)">Inherited · Manage in Drive</small>
          <div v-if="transferable(p)" class="row">
            <template v-if="manageable(p) && entry.file.ownedByMe && entry.file.capabilities?.canShare">
              <button v-if="p.type === 'user' && (entry === doc || p.role === 'writer')" :disabled="busy" @click="manage(entry.file, p, p.role === 'writer' ? 'reader' : 'writer')">
                Make {{ p.role === 'writer' ? 'Viewer' : 'Editor' }}
              </button>
              <button :disabled="busy" @click="manage(entry.file, p)">Remove access</button>
            </template>
            <button v-if="entry === doc && canShareVideo && p.type === 'user' && p.emailAddress && !recording?.permissions.some(other => other.id === p.id)"
              :disabled="busy" @click="offerVideo(p)">Share video as Viewer</button>
          </div>
        </div>
      </section>
    </template>
    <footer>
      <a :href="driveUrl(document)" target="_blank" rel="noopener">Manage in Drive</a>
      <button :disabled="busy" @click="run()">Refresh access</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog { width: min(540px, 94vw); max-height: 88dvh; overflow-wrap: anywhere; }
header, footer, .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
h2 { margin: 0; }
p, section, form { font-size: 14px; margin: 14px 0; }
section, footer { border-top: 1px solid var(--line); padding-top: 14px; }
form, .grant { display: grid; gap: 8px; margin-top: 12px; }
.grant .row { justify-content: start; }
.grant button { font-size: 13px; padding: 5px 8px; }
.row input { min-width: 0; flex: 1; }
label input { width: auto; }
</style>
