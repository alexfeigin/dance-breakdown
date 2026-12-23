<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowUpRightFromSquare, faChevronDown, faCircleInfo, faCircleNotch, faEnvelope, faFileLines, faFilm,
  faLink, faRotateRight, faShareNodes, faTriangleExclamation, faUserMinus, faUserPlus, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import { DriveError, type DriveFile } from '../lib/drive'
import { withKey } from '../lib/driveLibrary'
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
const expanded = shallowRef<Permission>()
const email = ref('')
const role = ref<'reader' | 'writer'>('reader')
const busy = ref(false)
const result = ref('')
const warning = ref('')
const includeVideo = ref(true)
const displayedVideo = ref(props.video?.id)
// The Video named in the link: the saved Breakdown's, with the resource key that opened it here.
const linkedVideo = shallowRef(props.video)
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
  const linked = plan.video?.kind === 'drive' ? withKey({ ...plan.video, resourceKey: undefined }, props.video, plan.video) : undefined
  linkedVideo.value = linked && { id: linked.id, resourceKey: linked.resourceKey }
  if (linked?.id !== displayedVideo.value) {
    displayedVideo.value = linked?.id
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
  if (!canShareVideo.value) warning.value = 'Video sharing unavailable. The recipient may need to request access.'
}

async function run(action?: () => Promise<string>) {
  if (busy.value) return
  expanded.value = undefined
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
      <h2 id="sharing">
        <FontAwesomeIcon :icon="replacement ? faFilm : faShareNodes" />
        {{ replacement ? 'Share the new video?' : 'Share Breakdown' }}
      </h2>
      <button class="quiet close" aria-label="Close" @click="emit('close')"><FontAwesomeIcon :icon="faXmark" /></button>
    </header>
    <p v-if="replacement && !result">Video access is unchanged. Choose who should see the new recording below.</p>
    <p v-if="busy" class="notice" role="status"><FontAwesomeIcon :icon="faCircleNotch" spin /> Checking Drive…</p>
    <p v-if="result" class="notice" role="status"><FontAwesomeIcon :icon="faCircleInfo" /> {{ result }}</p>
    <p v-if="warning" class="notice warning" role="alert"><FontAwesomeIcon :icon="faTriangleExclamation" /> {{ warning }}</p>
    <template v-if="doc">
      <form v-if="doc.file.capabilities?.canShare" @submit.prevent="invite">
        <div class="fields">
          <label>
            Email
            <span class="email">
              <FontAwesomeIcon :icon="faEnvelope" />
              <input v-model="email" type="email" placeholder="name@example.com" required :disabled="busy" />
            </span>
          </label>
          <label>
            Role
            <select v-model="role" :disabled="busy">
              <option value="reader">Viewer</option>
              <option value="writer">Editor</option>
            </select>
          </label>
        </div>
        <div class="invite">
          <label v-if="canShareVideo">
            <input v-model="includeVideo" type="checkbox" :disabled="busy" />
            <span>
              Include video
              <small v-if="!includeVideo">Video access stays unchanged.</small>
              <small v-else-if="role === 'writer'">Grants Viewer access to the video.</small>
            </span>
          </label>
          <button class="primary" :disabled="busy">
            <FontAwesomeIcon :icon="faUserPlus" />
            {{ displayedVideo && !canShareVideo && !busy ? 'Share without video' : 'Share' }}
          </button>
        </div>
      </form>
      <p v-else>You can copy the link. Ask the owner to change Breakdown access.</p>
      <div class="link">
        <input ref="link" readonly aria-label="App link" :value="appUrl(doc.file, linkedVideo)" />
        <button class="quiet" :disabled="busy" @click="copy"><FontAwesomeIcon :icon="faLink" /> Copy link</button>
      </div>
      <p class="hint">Send this link. No email is sent. Recipients sign in with Google.</p>
      <section v-for="entry in sections" :key="entry.file.id">
        <h3>
          <FontAwesomeIcon :icon="entry === doc ? faFileLines : faFilm" />
          <span>{{ entry === doc ? 'Breakdown' : 'Video' }}</span>
          <a :href="driveUrl(entry.file)" target="_blank" rel="noopener">
            {{ entry.file.name }} <FontAwesomeIcon :icon="faArrowUpRightFromSquare" />
          </a>
        </h3>
        <div v-for="p in entry.permissions" :key="p.id" class="grant">
          <div class="person">
            <span>{{ recipient(p) }}</span>
            <button v-if="manageable(p) && entry.file.ownedByMe && entry.file.capabilities?.canShare"
              class="quiet role-toggle" :disabled="busy" :aria-expanded="expanded === p"
              :aria-label="(labels[p.role] || p.role) + ' access for ' + recipient(p) + ' on ' + entry.file.name"
              @click="expanded = expanded === p ? undefined : p">
              {{ labels[p.role] || p.role }} <FontAwesomeIcon :icon="faChevronDown" />
            </button>
            <span v-else class="role">{{ labels[p.role] || p.role }}</span>
          </div>
          <small v-if="inheritedOnly(p)">Inherited · Manage in Drive</small>
          <div v-if="expanded === p" class="actions">
            <button class="quiet remove" :disabled="busy" @click="manage(entry.file, p)">
              <FontAwesomeIcon :icon="faUserMinus" /> Remove access
            </button>
            <button v-if="p.type === 'user' && (entry === doc || p.role === 'writer')" class="quiet"
              :disabled="busy" @click="manage(entry.file, p, p.role === 'writer' ? 'reader' : 'writer')">
              Make {{ p.role === 'writer' ? 'Viewer' : 'Editor' }}
            </button>
          </div>
          <button v-if="entry === doc && canShareVideo && transferable(p) && p.type === 'user' && p.emailAddress
            && !recording?.permissions.some(other => other.id === p.id)"
            class="quiet offer" :disabled="busy" @click="offerVideo(p)">
            <FontAwesomeIcon :icon="faFilm" /> Share video as Viewer
          </button>
        </div>
      </section>
    </template>
    <footer>
      <a :href="driveUrl(document)" target="_blank" rel="noopener" title="Manage in Drive">Manage <FontAwesomeIcon :icon="faArrowUpRightFromSquare" /></a>
      <button class="quiet" :disabled="busy" @click="run()"><FontAwesomeIcon :icon="faRotateRight" /> Refresh</button>
    </footer>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(560px, 94vw);
  max-height: 92dvh;
  padding: 18px 24px 10px;
  border: 0;
  border-radius: 18px;
  box-shadow: 0 16px 60px #172e2840;
  overflow-wrap: anywhere;
  font-size: 14px;
}
header, footer, .invite, .person, h2, h3, .link, .actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
header, footer, .person { justify-content: space-between; }
h2 { margin: 0; line-height: 1.25; }
h2 svg, h3 > svg { color: var(--accent); flex-shrink: 0; }
.quiet { background: transparent; color: var(--accent); border: 0; min-height: 36px; padding: 6px 8px; font-size: 13px; }
.quiet:hover:enabled { background: var(--accent-soft); }
.close { font-size: 18px; width: 38px; color: var(--muted); margin-right: -8px; }
.notice { display: flex; gap: 9px; color: var(--accent-dark); background: var(--accent-soft); padding: 10px 12px; border-radius: 8px; }
.notice svg { margin-top: 3px; }
.warning { background: #fff4df; color: #81480c; }
.fields { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; margin-top: 16px; }
.fields label { font-size: 13px; font-weight: 600; }
.email { position: relative; display: block; }
.email svg { position: absolute; left: 12px; top: 15px; color: var(--muted); pointer-events: none; }
.email input, select {
  display: block;
  width: 100%;
  font: inherit;
  font-size: 16px;
  font-weight: 400;
  color: var(--ink);
  margin-top: 5px;
  height: 44px;
  border: 1px solid #becbc3;
  border-radius: 9px;
  background: var(--paper);
}
.email input { padding: 0 10px 0 34px; }
.invite { margin: 12px 0 16px; }
.invite label { display: flex; gap: 8px; align-items: center; line-height: 1.35; min-height: 38px; cursor: pointer; }
.invite small { display: block; }
.invite input { width: 17px; height: 17px; margin: 0; flex-shrink: 0; accent-color: var(--accent); }
.primary { margin-left: auto; min-height: 42px; }
.link { background: var(--accent-soft); padding: 3px 5px 3px 12px; border-radius: 9px; }
.link input { background: transparent; color: var(--accent-dark); border: 0; min-width: 0; flex: 1; font: inherit; text-overflow: ellipsis; }
.link button:hover:enabled { background: var(--paper); }
.hint, small { color: var(--muted); font-size: 13px; }
.hint { margin: 6px 0 16px; }
section, footer { border-top: 1px solid var(--line); }
section { padding: 12px 0 8px; }
h3 { font-size: 15px; margin: 0 0 6px; }
a { font-weight: 600; font-size: 13px; text-decoration: none; }
a:hover { text-decoration: underline; }
a svg { font-size: 11px; margin-left: 3px; }
h3 a { margin-left: auto; text-align: right; font-weight: 500; }
.person { min-height: 36px; }
.role { color: var(--muted); font-size: 13px; font-weight: 500; }
.role-toggle { margin-right: -8px; flex-shrink: 0; }
.role-toggle svg { font-size: 11px; }
.role-toggle[aria-expanded="true"] { background: var(--accent-soft); }
.role-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
.actions { justify-content: flex-start; flex-wrap: wrap; gap: 0 6px; margin-left: -8px; }
.offer { margin-left: -8px; }
.remove { color: var(--danger); }
.remove:hover:enabled { background: #fff1ef; }
footer { padding-top: 6px; flex-wrap: wrap; }
footer button { margin-right: -8px; }
@media (max-width: 520px) {
  dialog { padding: 12px 16px 8px; }
  .fields { margin-top: 10px; gap: 8px; }
  .invite { display: grid; gap: 6px; margin: 6px 0 12px; }
  .primary { width: 100%; }
  .quiet { min-height: 40px; }
  .email input { padding-left: 9px; }
  .email svg { display: none; }
  .link input { font-size: 16px; }
  .hint { font-size: 12px; margin-bottom: 12px; }
}
</style>
