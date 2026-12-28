<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { itemName } from '../composables/deleting'
import { tell } from '../composables/messages'
import { about } from '../lib/wording'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowUpRightFromSquare, faChevronDown, faFileLines, faFilm,
  faLink, faRotateRight, faShareNodes, faUserMinus, faUserPlus, faXmark,
} from '@fortawesome/free-solid-svg-icons'
import AppDialog from './AppDialog.vue'
import FieldProblem from './FieldProblem.vue'
import type { Workspace } from '../composables/drive'
import type { DriveFile, Permission } from '../lib/drive/drive'
import { DriveError, InvitationRejected } from '../lib/drive/driveErrors'
import { videoReference, type VideoKeys } from '../lib/drive/driveLibrary'
import type { DriveReference } from '../lib/breakdown/types'
import { access, appUrl, changeRole, driveUrl, grantAtLeast, inheritedOnly, manageable, recipient, share, transferable, type Access, type ShareResult } from '../lib/drive/driveSharing'
import { explain } from '../lib/userFacingError'

const props = defineProps<{ workspace: Workspace; document: DriveFile; video?: DriveReference; videoKeys: VideoKeys; replacement: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { drive } = props.workspace
const lifetime = new AbortController()
const signal = AbortSignal.any([props.workspace.signal, lifetime.signal])
const link = ref<HTMLInputElement>()
const doc = shallowRef<Access>()
const recording = shallowRef<Access>()
const sections = computed(() => [doc.value, recording.value].filter((entry): entry is Access => !!entry))
const expanded = shallowRef<Permission>()
const email = ref('')
const role = ref<'reader' | 'writer'>('reader')
const busy = ref(false)
/** Something was changed, or could have been. */
const acted = ref(false)
/** Why the access isn't here. */
const unread = ref('')
/** Drive didn't take this address. */
const emailProblem = ref('')
const tones = { all: 'info', unsure: 'warning', nothing: 'error' } as const
// Taken now, because a late answer still belongs to this file and this account.
const { accountSignal } = props.workspace
const name = itemName(props.document)
const say = (text: string, done: ShareResult['done'] = 'all') => tell(about(name, text), { tone: tones[done], signal: accountSignal })
const includeVideo = ref(true)
const displayedVideo = ref(props.video?.id)
// The Video named in the link: the saved Breakdown's, with the resource key that opened it here.
const linkedVideo = shallowRef(props.video)
const canShareVideo = computed(() => recording.value?.file.capabilities?.canShare)
const labels: Record<string, string> = { reader: 'Viewer', commenter: 'Commenter', writer: 'Editor', owner: 'Owner' }

async function load() {
  doc.value = recording.value = undefined
  unread.value = ''
  // Read the latest saved reference without replacing the editor's draft.
  const { file, breakdown } = await props.workspace.documents.read(props.document, true)
  signal.throwIfAborted()
  if (!file.sha256Checksum) throw new DriveError('Cannot verify the Breakdown revision. Check access in Drive.')
  doc.value = { file, permissions: await drive.permissions(file, signal) }
  const linked = videoReference(breakdown, props.videoKeys)
  linkedVideo.value = linked && { id: linked.id, resourceKey: linked.resourceKey }
  if (linked?.id !== displayedVideo.value) {
    displayedVideo.value = linked?.id
    includeVideo.value = false
    say('The recording changed in Drive, so it isn’t included any more. Review it before sharing.', 'unsure')
  }
  if (!linked) return
  try {
    const video = await access(drive, linked, signal)
    if (!video.file.mimeType.startsWith('video/')) throw new DriveError('Invalid Video.')
    recording.value = video
  } catch {
    signal.throwIfAborted()
  }
}

/** Change something, tell what came of it, also if the dialog is closed by then, and read the access again. */
async function run(action?: () => Promise<string | ShareResult>) {
  if (busy.value) return
  expanded.value = undefined
  busy.value = true
  emailProblem.value = ''
  if (action) {
    acted.value = true
    try {
      const outcome = await action()
      if (typeof outcome === 'string') say(outcome)
      // Drive refused the address, so nothing happened that needs telling.
      else if (outcome.done === 'nothing' && !signal.aborted) emailProblem.value = outcome.text
      else say(outcome.text, outcome.done)
    } catch (error) {
      if (error instanceof InvitationRejected) say(error.message, 'nothing')
      else say((explain(error) ?? '') + ' Change unconfirmed. Check access before retrying.', 'unsure')
    }
  }
  try {
    if (!signal.aborted) await load()
  } catch (error) {
    if (!signal.aborted) unread.value = explain(error) ?? 'Check your connection.'
  } finally {
    busy.value = false
  }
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
    say('App link copied. Access unchanged.')
  } catch {
    say('This browser didn’t let the app copy. The link is selected, so you can copy it yourself.', 'unsure')
  }
}

onMounted(() => run())
onBeforeUnmount(() => lifetime.abort())
</script>

<template>
  <AppDialog aria-labelledby="sharing" @close="emit('close')">
    <header>
      <h2 id="sharing">
        <FontAwesomeIcon :icon="replacement ? faFilm : faShareNodes" />
        {{ replacement ? 'Share the new Video?' : 'Share Breakdown' }}
      </h2>
      <button class="quiet icon-only" aria-label="Close" @click="emit('close')"><FontAwesomeIcon :icon="faXmark" /></button>
    </header>
    <p v-if="replacement && !acted">Video access is unchanged. Choose who should see the new recording below.</p>
    <p v-if="busy" class="muted" role="status">Checking Drive…</p>
    <p v-else-if="unread">Who has access can’t be shown right now. {{ unread }}</p>
    <template v-if="doc">
      <form v-if="doc.file.capabilities?.canShare" @submit.prevent="invite">
        <div class="fields">
          <label>
            Email
            <input v-model="email" type="email" placeholder="name@example.com" required :disabled="busy"
              :aria-invalid="!!emailProblem" aria-describedby="email-problem" @input="emailProblem = ''" />
          </label>
          <label>
            Role
            <select v-model="role" :disabled="busy">
              <option value="reader">Viewer</option>
              <option value="writer">Editor</option>
            </select>
          </label>
        </div>
        <FieldProblem id="email-problem" :text="emailProblem" />
        <p v-if="displayedVideo && !canShareVideo && !busy" class="hint">Video sharing unavailable. The recipient may need to request access.</p>
        <div class="invite">
          <label v-if="canShareVideo">
            <input v-model="includeVideo" type="checkbox" :disabled="busy" />
            <span>
              Include Video
              <small v-if="!includeVideo">Video access stays unchanged.</small>
              <small v-else-if="role === 'writer'">Grants Viewer access to the Video.</small>
            </span>
          </label>
          <button class="primary" :disabled="busy">
            <FontAwesomeIcon :icon="faUserPlus" />
            {{ displayedVideo && !canShareVideo && !busy ? 'Share without Video' : 'Share' }}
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
            <button class="quiet danger-text" :disabled="busy" @click="manage(entry.file, p)">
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
            <FontAwesomeIcon :icon="faFilm" /> Share Video as Viewer
          </button>
        </div>
      </section>
    </template>
    <footer>
      <a :href="driveUrl(document)" target="_blank" rel="noopener" >Manage in Drive <FontAwesomeIcon :icon="faArrowUpRightFromSquare" /></a>
      <button class="quiet" :disabled="busy" @click="run()"><FontAwesomeIcon :icon="faRotateRight" /> Refresh</button>
    </footer>
  </AppDialog>
</template>

<style scoped>
dialog {
  width: min(560px, 94vw);
}
footer, .invite, .person, h3, .link, .actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
footer, .person { justify-content: space-between; }
h3 > svg { color: var(--accent); flex-shrink: 0; }
h3 > span { flex: none; }
.quiet:not(.icon-only) { min-height: 36px; padding: 6px 8px; font-size: 13px; }
.fields { display: grid; grid-template-columns: minmax(0, 1fr) 112px; gap: 12px; margin-top: 16px; }
.fields label { font-size: 13px; font-weight: 600; }
.fields input, .fields select { display: block; width: 100%; height: 42px; margin-top: 5px; font-weight: 400; }
.invite { margin: 12px 0 16px; }
.invite label { display: flex; gap: 8px; align-items: center; line-height: 1.35; min-height: 38px; cursor: pointer; }
.invite small { display: block; }
.invite input { margin: 0; }
.primary { margin-left: auto; min-height: 42px; }
.link { background: var(--accent-soft); padding: 3px 5px 3px 12px; border-radius: 8px; }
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
h3 a { min-width: 0; margin-left: auto; text-align: right; font-weight: 500; }
.person { min-height: 36px; }
.role { color: var(--muted); font-size: 13px; font-weight: 500; }
.role-toggle { margin-right: -8px; flex-shrink: 0; }
.role-toggle svg { font-size: 11px; }
.role-toggle[aria-expanded="true"] { background: var(--accent-soft); }
.role-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
.actions { justify-content: flex-start; flex-wrap: wrap; gap: 0 6px; margin-left: -8px; }
.offer { margin-left: -8px; }
footer { padding-top: 6px; flex-wrap: wrap; }
footer button { margin-right: -8px; }
@media (max-width: 520px) {
  .fields { margin-top: 10px; gap: 8px; }
  .invite { display: grid; gap: 6px; margin: 6px 0 12px; }
  .primary { width: 100%; }
  .quiet:not(.icon-only) { min-height: 40px; }
  .link input { font-size: 16px; }
  .hint { font-size: 12px; margin-bottom: 12px; }
}
</style>
