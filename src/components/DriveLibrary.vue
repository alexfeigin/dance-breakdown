<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faFile, faFilm, faFolderPlus, faPlus, faRotateRight, faClockRotateLeft,
  faUserGroup, faFileLines, faFolderOpen,
} from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import { children, DriveError, folderType, type DriveFile } from '../lib/drive'
import { accessChange, addFolder, checkPath, isDocument, moveItem, videoReference, withKey } from '../lib/driveLibrary'
import type { BreakdownAction } from '../lib/breakdownActions'
import { tellApart } from '../lib/lookalikes'
import { matchesSearch } from '../lib/breakdownSearch'
import { downloadText } from '../lib/browser'
import { hasDraft, newDrafts, takeDraft } from '../lib/driveDraft'
import { leasedWorkspace, leaseName, leasesSupported, requestLease, tryLease } from '../lib/editLease'
import { beginDocument, finishDocument } from '../lib/driveCreate'
import { fileSlug } from '../lib/markdown'
import { exportBreakdown } from '../lib/transfer'
import type { DriveReference } from '../lib/types'
import { confirmTrash, offerUnusedVideo, trashBreakdown } from '../composables/driveDelete'
import { ask } from '../composables/confirmation'
import { createNotice } from '../composables/createNotice'
import { flash } from '../composables/flash'
import { exceedsVideoLimit, videoLimitLabel } from '../lib/videoSize'
import { UserFacingError } from '../lib/userFacingError'
import AppMessage from './AppMessage.vue'
import DriveThumbnail from './DriveThumbnail.vue'
import DriveRecent from './DriveRecent.vue'
import ItemMenu from './ItemMenu.vue'
import FolderForm from './FolderForm.vue'
import FolderTile from './FolderTile.vue'
import FolderTrail from './FolderTrail.vue'
import MoveBar from './MoveBar.vue'
import DriveShare from './DriveShare.vue'
import SaveCopy from './SaveCopy.vue'
import BreakdownMenu from './BreakdownMenu.vue'
import BreakdownCard from './BreakdownCard.vue'

const props = defineProps<{
  workspace: Workspace; selecting?: boolean; search?: string
  /** The connection ended. The workspace stays on screen as last seen, and nothing here asks Drive. */
  lapsed?: boolean
  /** The address of the Breakdown that opens once Drive is connected again. */
  opening?: string
}>()
/** Kept by the page, so it survives a reconnect. */
const showRecent = defineModel<boolean>('showRecent', { default: false })
const emit = defineEmits<{ select: [file: DriveFile]; tiles: [count: number] }>()
const router = useRouter()
const target = props.workspace
const { drive, videos, breakdowns } = target
const lifetime = new AbortController()
const signal = AbortSignal.any([target.signal, lifetime.signal])
onBeforeUnmount(() => lifetime.abort())
const path = shallowRef(props.selecting ? [videos] : [...target.path])
const folder = computed(() => path.value.at(-1)!)
const documents = computed(() => path.value[0].id === breakdowns.id)
const files = shallowRef<DriveFile[]>([])
const moving = shallowRef<{ item: DriveFile; from: DriveFile[] }>()
const busy = ref(false)
const refreshing = ref(false)
const message = ref('')
/** What was asked for happened, but `message` says what didn't go with it. */
const partly = ref(false)
watch(message, () => { partly.value = false }, { flush: 'sync' })
function warn(text: string) {
  message.value = text
  partly.value = true
}
const creating = ref(false)
const recent = target.recent
const locked = computed(() => busy.value || !!props.lapsed)
const menuNote = computed(() => props.lapsed ? 'Reconnect to use these.' : undefined)
const moveNotice = computed(() => moving.value && accessChange(moving.value.from, path.value, !!moving.value.item.ownedByMe))
const canCreate = computed(() => folder.value.capabilities?.canAddChildren)

async function run(action: () => Promise<void>, uncertain = 'Drive request failed. Refresh and try again.') {
  if (busy.value) return
  busy.value = true
  message.value = ''
  try {
    await action()
  } catch (cause) {
    if (!signal.aborted) message.value = cause instanceof UserFacingError ? cause.message : uncertain
  } finally {
    busy.value = false
  }
}

// Only the newest listing request may change the screen.
let latest = 0
async function browse(next: DriveFile[]) {
  creating.value = false
  const request = ++latest
  const settle = target.asking()
  const checked = await checkPath(drive, next, signal)
  const items = settle(checked.at(-1)!, await children(drive, checked.at(-1)!.id, signal))
  signal.throwIfAborted()
  // A folder that was left still gets its fresh listing remembered for next time.
  if (request !== latest) return target.listed(checked, items)
  path.value = checked
  files.value = items
  if (props.selecting) target.listed(checked, items)
  else target.browsed(checked, items)
}

/**
 * A visited folder shows its remembered listing at once and refreshes in the
 * background. Writes re-check Drive themselves, so nothing acts on the
 * remembered copy. A folder never visited loads before it shows.
 */
function navigate(next: DriveFile[]) {
  const remembered = target.remembered(next)
  if (props.lapsed) return showRemembered(remembered ? next : [breakdowns])
  if (!remembered || busy.value) return run(() => browse(next))
  creating.value = false
  message.value = ''
  path.value = next
  files.value = remembered
  if (!props.selecting) target.browsed(next, remembered, false)
  refreshing.value = true
  const request = browse(next)
  const current = latest
  request.catch(cause => {
    if (!signal.aborted && current === latest) {
      message.value = cause instanceof UserFacingError ? cause.message : 'Drive request failed. Refresh and try again.'
    }
  }).finally(() => {
    if (current === latest) refreshing.value = false
  })
}

/** Without a connection only visited folders can be shown. */
const visited = (next: DriveFile[]) => !props.lapsed || !!target.remembered(next)
const trail = computed(() => path.value.map((part, i) => ({ name: part.name, disabled: busy.value || !visited(path.value.slice(0, i + 1)) })))
function showRemembered(next: DriveFile[]) {
  path.value = next
  files.value = target.remembered(next) ?? []
  // A reconnect returns to this folder.
  target.browsed(next, files.value, false)
}
watch(() => props.lapsed, () => {
  // Requests end with the connection, and their failures are not news.
  latest++
  refreshing.value = creating.value = false
  message.value = sharedMessage.value = recentMessage.value = ''
  sharing.value = copying.value = undefined
  const from = moving.value?.from
  moving.value = undefined
  if (from) showRemembered(target.remembered(from) ? from : [breakdowns])
})

/** Refresh always reads Drive before showing. */
function reload() {
  void run(() => browse(path.value))
  void refreshRecent()
  if (showShared.value) void refreshShared()
}

async function create(name: string) {
  await addFolder(drive, path.value, name, signal)
  signal.throwIfAborted()
  await browse(path.value)
}

/* ---------- Create: a new Breakdown in the open folder, from the section's heading, or for a video, from its tile. ---------- */
/** Whether a new Breakdown has a folder on screen to go in. */
const canStart = computed(() => !props.selecting && !moving.value && !showRecent.value && documents.value && !!canCreate.value)
const starting = ref(false)
/** The video that the new Breakdown is for. */
const startingFor = ref<string>()
const notice = computed(() => !props.selecting && createNotice.value?.account === target.account.permissionId ? createNotice.value.text : '')
function dropNotice() {
  if (notice.value) createNotice.value = undefined
}
onBeforeUnmount(dropNotice)
/** Any action in the library answers the notice. */
function acted(event: MouseEvent) {
  if ((event.target as Element).closest('a, button, summary')) dropNotice()
}
function start() {
  if (canStart.value) begin(path.value)
}
/** Videos have folders of their own, so the Breakdown goes to the top of the Breakdowns folder. */
function startFor(video: DriveFile) {
  begin([breakdowns], withKey(video, target.known.get(video.id)))
}
/** Nothing is created in Drive yet. The editor does that, once there is something to save. */
function begin(place: DriveFile[], video?: DriveFile) {
  if (locked.value) return
  dropNotice()
  starting.value = true
  startingFor.value = video?.id
  void run(async () => {
    const fileId = await beginDocument({ ...target, signal }, place, shared => ask({
      title: 'Create in a shared folder?', action: 'Create',
      message: 'People with access to “' + shared.name + '” will be able to see this Breakdown.',
    }, signal), video)
    if (fileId && !signal.aborted) await editNew(fileId)
  }).finally(() => {
    starting.value = false
    startingFor.value = undefined
  })
}
const editNew = (fileId: string) => router.push({ name: 'drive', params: { fileId }, query: { edit: '1', new: '1' } })

/* ---------- Breakdowns with input that Drive never got, such as after closing the tab. They have no tile. ---------- */
const drafts = shallowRef<ReturnType<typeof newDrafts>>([])
const readDrafts = () => { drafts.value = props.selecting ? [] : newDrafts(target.account.permissionId) }
readDrafts()
window.addEventListener('storage', readDrafts)
onBeforeUnmount(() => window.removeEventListener('storage', readDrafts))
const unfinished = computed(() => moving.value || showRecent.value || !documents.value ? []
  : drafts.value.filter(draft => !files.value.some(file => file.id === draft.doc.id)))
async function discard({ title, doc }: (typeof drafts.value)[number]) {
  const account = target.account.permissionId
  const { id } = doc
  const name = '“' + (title || 'Untitled') + '”'
  // It may have arrived although its answer didn't.
  const found = doc.hashes.length ? await target.drive.metadata({ id }, signal).catch(() => undefined) : undefined
  signal.throwIfAborted()
  const place = found && !found.trashed ? await checkPath(target.drive, doc.path, signal).catch(() => []) : []
  signal.throwIfAborted()
  if (!await ask({
    title: found ? 'Discard this draft?' : 'Discard this Breakdown?', action: 'Discard', destructive: true,
    message: found ? name + ' is in Google Drive and stays there. This removes the draft from this browser, with any edits since. This can’t be undone.'
      : doc.hashes.length ? name + ' was sent to Google Drive without an answer. If it arrived, it stays there, and Refresh shows it. This removes it from this browser and can’t be undone.'
        : name + ' is only in this browser. This can’t be undone.',
  }, signal)) return
  // Asking the other tab to hand over would make it save this first.
  const lease = leasesSupported() ? await tryLease(leaseName(account, id), async () => 'busy') : undefined
  if (!lease && leasesSupported()) throw new UserFacingError('Another tab is editing this Breakdown. Discard the draft there.')
  try {
    while (hasDraft(account, id)) if (!takeDraft(account, id, lease?.id ?? 'discard').replace()) break
    finishDocument(account, id)
    if (found && place.length) {
      target.added(found, place)
      files.value = target.remembered(path.value) ?? files.value
      target.documents.read(found).catch(() => {})
    }
  } finally {
    lease?.release()
    readDrafts()
  }
}
defineExpose({ start, canStart, starting, locked })

async function move() {
  const choice = moving.value!
  const moved = await moveItem(drive, choice.from, choice.item, path.value, signal, warning => {
    if (!signal.aborted) warn(warning)
  })
  signal.throwIfAborted()
  target.moved(moved, choice.from.at(-1)!, folder.value)
  files.value = [moved, ...files.value.filter(file => file.id !== moved.id)]
  moving.value = undefined
  await browse(path.value)
}

async function pick() {
  const [selection] = await target.pick(signal)
  if (!selection || signal.aborted) return
  const file = await drive.metadata(selection, signal)
  signal.throwIfAborted()
  if (!isDocument(file)) throw new DriveError('Select a Breakdown file in Google Picker.')
  if (!file.capabilities?.canDownload) throw new DriveError('Download denied. Ask the owner for access.')
  target.selected(file)
  await router.push({ name: 'drive', params: { fileId: file.id } })
}

// The tiles on screen come from this browser until Drive answers. A failed answer leaves them alone.
const sharedMessage = ref('')
let sharedRequest: AbortController | undefined
async function refreshShared() {
  if (props.lapsed) return
  sharedRequest?.abort()
  const request = sharedRequest = new AbortController()
  sharedMessage.value = ''
  try {
    await target.refreshShared(AbortSignal.any([signal, request.signal]))
  } catch {
    if (!signal.aborted && !request.signal.aborted) sharedMessage.value = 'Could not check which Breakdowns are shared with you. Refresh to try again.'
  }
}

const recentMessage = ref('')
let recentRequest: AbortController | undefined
async function refreshRecent() {
  if (props.lapsed) return
  recentRequest?.abort()
  const request = recentRequest = new AbortController()
  recentMessage.value = ''
  try {
    await target.refreshRecent(AbortSignal.any([signal, request.signal]))
  } catch {
    if (!signal.aborted && !request.signal.aborted) recentMessage.value = 'Could not check your recent Breakdowns in Drive. This list may be out of date.'
  }
}

if (!props.selecting) void refreshRecent()
if (!props.selecting && documents.value && path.value.length === 1) {
  files.value = target.files
  target.documents.show(files.value)
} else void navigate(path.value)
// Discovery can confirm a newer root listing after a remembered one was shown.
watch(target.listing, () => {
  if (!props.selecting && documents.value && !busy.value && !moving.value) {
    files.value = target.remembered(path.value) ?? files.value
  }
})
const showShared = computed(() => !props.selecting && !moving.value && !showRecent.value && documents.value && path.value.length === 1)
watch(showShared, visible => {
  if (visible) void refreshShared()
  else sharedRequest?.abort()
}, { immediate: true })
// A Breakdown someone else keeps in this folder already has a tile above.
const sharedFiles = computed(() => target.shared.value.filter(file => !files.value.some(item => item.id === file.id))
  .sort((a, b) => a.name.localeCompare(b.name)))
const folders = computed(() => files.value.filter(file => file.mimeType === folderType))
const items = computed(() => files.value.filter(file => file.mimeType !== folderType
  && (!props.selecting || file.mimeType.startsWith('video/'))))

/** Undefined while it loads. Without a connection nothing is loading. */
function preview({ id }: DriveFile) {
  const known = target.documents.preview(id)
  return known === undefined && props.lapsed ? null : known
}
/** Lines for the tiles of one grid that would otherwise look the same. A search doesn't change them. */
function differences(listed: DriveFile[]) {
  return tellApart(listed.flatMap(file => {
    const breakdown = isDocument(file) && preview(file)
    return breakdown ? [{ id: file.id, fileName: file.name, breakdown }] : []
  }))
}
const itemDetails = computed(() => differences(items.value))
const sharedDetails = computed(() => differences(sharedFiles.value))
const isVideo = (file: DriveFile) => file.mimeType.startsWith('video/')
/** A tile asks for the editor. Without edit rights the page stays in View mode. */
const address = (file: DriveFile, from?: 'shared') => ({ name: 'drive', params: { fileId: file.id }, query: { ...(from && { from }), edit: '1' } })
const isOpening = (file: DriveFile, from?: 'shared') => !!props.opening && router.resolve(address(file, from)).fullPath === props.opening

/* ---------- search: the tiles on screen. Folders stay, because what is inside them isn't searched. ---------- */
const searching = computed(() => !!props.search?.trim())
const found = (file: DriveFile) => matchesSearch(props.search ?? '', isDocument(file) ? target.documents.preview(file.id) : undefined, file.name)
const shownItems = computed(() => items.value.filter(found))
const shownShared = computed(() => sharedFiles.value.filter(found))
const shownRecent = computed(() => recent.value.filter(found))
watch(() => showRecent.value ? recent.value.length : items.value.filter(isDocument).length + (showShared.value ? sharedFiles.value.length : 0),
  count => emit('tiles', count), { immediate: true })

/* ---------- actions on a Breakdown's tile. Each asks Drive for the current file and rights first. ---------- */
const sharing = shallowRef<{ file: DriveFile; video?: DriveReference }>()
const copying = shallowRef<DriveFile>()
// A tile has no Picker choice or link to take a Video's key from, only the Breakdown.
const videoKeys = { picked: [] }
const alert = ref<InstanceType<typeof AppMessage>>()

/** Rights as last listed. Drive decides again when an action runs. */
function hiddenActions({ capabilities }: DriveFile, movable: boolean) {
  return [
    ...(capabilities?.canEdit ? [] : ['open'] as const),
    ...(capabilities?.canEdit && capabilities.canTrash ? [] : ['delete'] as const),
    ...(movable ? [] : ['move'] as const),
  ]
}

/** The tile shows Drive's version. Acting on it would leave out, or orphan, edits that only this browser has. */
function checkDraft(file: DriveFile) {
  if (hasDraft(target.account.permissionId, file.id)) {
    throw new UserFacingError('“' + file.name + '” has unsaved edits in this browser. Open it to save or discard them first.')
  }
}

async function act(action: BreakdownAction, listed: DriveFile, from?: 'shared') {
  const file = withKey(listed, target.known.get(listed.id))
  const visit = (screen?: 'print', edit?: '1') => router.push({
    name: 'drive', params: { fileId: file.id, screen }, query: { ...(from && { from }), ...(edit && { edit }) },
  })
  if (action === 'open') return visit(undefined, '1')
  if (action === 'view') return visit()
  if (action === 'print') return visit('print')
  if (action === 'move') return startMove(listed)
  // What the tile shows, before the fresh read below replaces it.
  const seen = target.documents.revision(file.id) ?? file.sha256Checksum
  await run(async () => {
    checkDraft(file)
    if (action === 'duplicate') {
      copying.value = file
      return
    }
    const current = await target.documents.read(file, true)
    signal.throwIfAborted()
    if (action === 'export') {
      downloadText(fileSlug(current.plan.title) + '.json', JSON.stringify(exportBreakdown(current.plan), null, 2), 'application/json')
    } else if (action === 'share') sharing.value = { file: current.file, video: videoReference(current.plan, videoKeys) }
    else if (action === 'delete') {
      if (!seen || seen !== current.file.sha256Checksum) {
        throw new UserFacingError('“' + file.name + '” changed in Drive since this page loaded it, so it was not deleted. '
          + (found(listed) ? 'Its tile is up to date now. Check it, then delete it again.'
            : 'It no longer matches your search. Clear the search to check it.'))
      }
      await remove(current.file, current.plan.video)
    }
  }, action === 'delete' ? 'Change unconfirmed. Check Drive before retrying.' : undefined)
  await nextTick()
  if (message.value) (alert.value?.$el as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' })
}

async function remove(file: DriveFile, video: DriveReference | object | null) {
  if (!await confirmTrash(file, signal)) return
  // As in the editor, a tab that is editing saves and hands over first, or refuses.
  const lease = leasesSupported()
    ? await requestLease(leaseName(target.account.permissionId, file.id), async () => 'busy', signal) : undefined
  try {
    // Another tab can have started editing while the dialog was open, or left its edits behind just now.
    checkDraft(file)
    await trashBreakdown(leasedWorkspace(target, lease), file, signal)
  } finally {
    lease?.release()
  }
  // A listing requested before the deletion must not bring the tile back.
  latest++
  refreshing.value = false
  files.value = files.value.filter(item => item.id !== file.id)
  flash('Breakdown moved to trash.', 8000)
  if (!video || !('id' in video)) return
  const problem = await offerUnusedVideo(target, video, signal)
  if (problem) warn('Breakdown moved to trash. ' + problem)
}

function startMove(item: DriveFile) {
  creating.value = false
  moving.value = { item, from: path.value }
}

function openLibrary(root: DriveFile) {
  showRecent.value = false
  void navigate([root])
}
</script>

<template>
  <div class="library" @click.capture="acted">
    <DriveShare v-if="sharing" :workspace="target" :document="sharing.file" :video="sharing.video" :video-keys="videoKeys"
      :replacement="false" @close="sharing = undefined" />
    <SaveCopy v-if="copying" :workspace="target" :document="copying" :video-keys="videoKeys" persist @close="copying = undefined" />
    <div v-if="!selecting && !moving" class="tabs">
      <button :disabled="busy" :aria-pressed="documents && !showRecent" @click="openLibrary(breakdowns)">
        <FontAwesomeIcon :icon="faFileLines" /> {{ breakdowns.name }}
      </button>
      <button :disabled="busy || !visited([videos])" :aria-pressed="!documents && !showRecent" @click="openLibrary(videos)">
        <FontAwesomeIcon :icon="faFilm" /> {{ videos.name }}
      </button>
      <button v-if="recent.length || showRecent" :disabled="busy" :aria-pressed="showRecent" aria-label="Recent on Drive"
        @click="showRecent = true; creating = false; refreshRecent()">
        <FontAwesomeIcon :icon="faClockRotateLeft" /> Recent
      </button>
    </div>
    <AppMessage v-if="notice" tone="warning" class="notice-row">{{ notice }}</AppMessage>
    <template v-if="showRecent">
      <AppMessage v-if="recentMessage" tone="warning" role="status" class="notice-row">{{ recentMessage }}</AppMessage>
      <DriveRecent :files="shownRecent" :opening="opening" />
      <p v-if="!recent.length" class="empty-state">No recent Breakdowns available.</p>
      <p v-else-if="!shownRecent.length" class="empty-state" role="status">No recent Breakdowns match “{{ search }}”.</p>
    </template>
    <template v-else>
      <MoveBar v-if="moving" :name="moving.item.name" :busy="busy" :allowed="!!canCreate && moving.from.at(-1)?.id !== folder.id"
        :notice="moveNotice || undefined" @move="run(move)" @cancel="moving = undefined" />
      <div class="tools">
        <button v-if="!selecting && !moving && documents" :disabled="locked" class="quiet open" @click="run(pick)">
          <FontAwesomeIcon :icon="faFolderOpen" /> Open another Breakdown
        </button>
        <strong v-else-if="selecting">Your {{ videos.name }} folder</strong>
        <div class="icons">
          <button v-if="!selecting && canCreate" class="quiet icon-only" title="New folder" aria-label="New folder" :disabled="locked"
            @click="creating = !creating"><FontAwesomeIcon :icon="faFolderPlus" /></button>
          <button class="quiet icon-only" title="Refresh" aria-label="Refresh" :disabled="locked" @click="reload">
            <FontAwesomeIcon :icon="faRotateRight" :spin="busy || refreshing" />
          </button>
        </div>
      </div>
      <FolderTrail v-if="path.length > 1 || moving" label="Drive folders" :parts="trail" @open="navigate(path.slice(0, $event + 1))" />
      <FolderForm v-if="creating" :busy="busy" @create="run(() => create($event))" @cancel="creating = false" />
      <AppMessage v-if="message" :tone="partly ? 'warning' : 'error'" ref="alert">{{ message }}</AppMessage>
      <p v-if="searching && !moving" class="muted" role="status">
        {{ shownItems.length + (showShared ? shownShared.length : 0) ? 'Searching' : 'Nothing matches “' + search + '” in' }}
        “{{ folder.name }}”{{ showShared && sharedFiles.length ? ' and Shared with you' : '' }}. Folders inside it aren’t searched.
      </p>
      <p v-if="busy" class="visually-hidden" role="status">{{ starting ? 'Opening a new Breakdown…' : 'Loading Drive files…' }}</p>
      <p v-if="moving && !folders.length && moving.from.at(-1)?.id === folder.id && !busy" class="muted">
        {{ path.length > 1 ? 'Go up a level or create a new folder.' : 'Create a new folder to move this item into.' }}
      </p>
      <ul v-if="unfinished.length" class="unfinished">
        <li v-for="draft in unfinished" :key="draft.doc.id" class="panel">
          <span><strong>{{ draft.title || 'Untitled' }}</strong> <span class="muted">{{ draft.doc.hashes.length ? 'Not confirmed in Drive' : 'Not in Drive yet' }}</span></span>
          <button class="small" :disabled="locked" :aria-label="'Open ' + (draft.title || 'Untitled')" @click="editNew(draft.doc.id)">Open</button>
          <button class="small quiet" :disabled="locked" :aria-label="'Discard ' + (draft.title || 'Untitled')" @click="run(() => discard(draft))">Discard</button>
        </li>
      </ul>
      <ul v-if="folders.length" class="folders">
        <FolderTile v-for="file in folders" :key="file.id" :name="file.name"
          :disabled="busy || moving?.item.id === file.id || !visited([...path, file])" @open="navigate([...path, file])">
          <ItemMenu v-if="!moving && !selecting" :name="file.name" :busy="locked" :note="menuNote" @move="startMove(file)" />
        </FolderTile>
      </ul>
      <ul v-if="!moving && shownItems.length" class="grid" :class="{ videos: !documents && !selecting }">
        <template v-for="file in shownItems" :key="file.id">
          <BreakdownCard v-if="documents && isDocument(file)" :to="address(file)" :opening="isOpening(file)"
            :file-name="file.name" :breakdown="preview(file)" :detail="itemDetails.get(file.id)">
            <BreakdownMenu place="drive" :name="file.name" :busy="locked" :note="menuNote" :hidden="hiddenActions(file, true)" @choose="act($event, file)" />
          </BreakdownCard>
          <li v-else-if="selecting" class="tile">
            <button class="file" :disabled="busy || exceedsVideoLimit(Number(file.size))" @click="emit('select', file)">
              <DriveThumbnail :file="file" compact />
              <span>{{ file.name }}<small v-if="exceedsVideoLimit(Number(file.size))">Over {{ videoLimitLabel }}</small></span>
            </button>
          </li>
          <li v-else class="panel footer-tile video-tile">
            <div>
              <DriveThumbnail v-if="isVideo(file)" :file="file" />
              <span class="file">
                <FontAwesomeIcon v-if="!isVideo(file)" :icon="faFile" />
                {{ file.name }}
              </span>
            </div>
            <div class="video-footer">
              <small v-if="isVideo(file) && exceedsVideoLimit(Number(file.size))">Over {{ videoLimitLabel }}</small>
              <button v-else-if="!documents && isVideo(file) && file.capabilities?.canDownload" class="start small" :disabled="locked"
                :aria-label="'Create Breakdown with ' + file.name" @click="startFor(file)">
                <FontAwesomeIcon :icon="startingFor === file.id ? faRotateRight : faPlus" :spin="startingFor === file.id" /> Create Breakdown
              </button>
              <ItemMenu :name="file.name" :busy="locked" :note="menuNote" @move="startMove(file)" />
            </div>
          </li>
        </template>
      </ul>
      <p v-else-if="!items.length && !folders.length && !busy && !message && !moving" class="empty-state">
        <template v-if="selecting">No videos here yet. Upload one or browse Drive.</template>
        <template v-else>
          No files in your Drive folder “{{ folder.name }}” yet.
          <template v-if="!documents && path.length === 1">Videos you add to a Breakdown appear here.</template>
          <template v-if="canStart && !lapsed">
            Choose Create to start a Breakdown here{{ path.length === 1 ? ', or save one from this browser with Save to Google Drive' : '' }}.
          </template>
        </template>
      </p>
      <section v-if="showShared && (shownShared.length || sharedMessage)" class="shared">
        <h3><FontAwesomeIcon :icon="faUserGroup" /> Shared with you</h3>
        <AppMessage v-if="sharedMessage" tone="warning" role="status">{{ sharedMessage }}</AppMessage>
        <ul class="grid">
          <BreakdownCard v-for="file in shownShared" :key="file.id" :to="address(file, 'shared')" :opening="isOpening(file, 'shared')"
            :file-name="file.name" :breakdown="preview(file)" :detail="sharedDetails.get(file.id)">
            <BreakdownMenu place="drive" :name="file.name" :busy="locked" :note="menuNote" :hidden="hiddenActions(file, false)" @choose="act($event, file, 'shared')" />
          </BreakdownCard>
        </ul>
      </section>
    </template>
  </div>
</template>

<style scoped>
.shared h3 { display: flex; align-items: center; gap: 9px; margin: 24px 0 12px; font-size: 17px; }
.shared h3 svg { color: var(--accent); }
.library { min-width: 0; overflow-wrap: anywhere; }
.tabs, .tools, .icons { display: flex; align-items: center; }
.tabs { gap: 20px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.tabs button { background: transparent; border: 0; }
.notice-row { margin-top: 12px; }
.tabs button { padding: 12px 2px; border-radius: 0; border-bottom: 3px solid transparent; margin-bottom: -1px; color: var(--muted); }
.tabs [aria-pressed="true"] { color: var(--accent-dark); border-color: var(--accent); }
.tabs button:hover { background: var(--accent-soft); }
.tools { margin: 5px 0; font-size: 14px; }
.tools .open { padding-left: 2px; }
.icons { margin-left: auto; }
.grid, .folders { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(min(290px, 100%), 1fr)); gap: 16px; }
.videos { grid-template-columns: repeat(auto-fill, minmax(min(225px, 100%), 1fr)); }
.video-footer { display: flex; align-items: center; gap: 8px; padding: 6px 5px 6px 12px; border-top: 1px solid var(--line); }
.video-footer > :last-child { margin-left: auto; }
.video-footer small { color: var(--danger); font-size: 13px; }
.start { color: var(--accent-dark); min-height: 34px; }
.folders { margin-bottom: 14px; gap: 8px; }
.unfinished { list-style: none; padding: 0; margin: 0 0 14px; display: grid; gap: 8px; }
.unfinished li { display: flex; align-items: center; gap: 8px; padding: 8px 12px; font-size: 14px; }
.unfinished li > span { flex: 1; min-width: 0; }
.unfinished .muted { display: inline-block; }
.video-tile .file { display: flex; align-items: center; gap: 10px; padding: 12px 14px; font-size: 14px; font-weight: 600; }
.video-tile .file svg { color: var(--accent); font-size: 17px; }
.file small { display: block; color: var(--danger); }
.empty-state { margin: 14px 0; }
@media (max-width: 500px) {
  .tabs { gap: 10px; }
  .tabs button { font-size: 13px; }
}
</style>
