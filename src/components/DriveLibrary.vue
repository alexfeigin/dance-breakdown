<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faFile, faFilm, faFolderPlus, faPlus, faRotateRight, faClockRotateLeft,
  faUserGroup, faFileLines, faFolderOpen,
} from '@fortawesome/free-solid-svg-icons'
import type { Workspace } from '../composables/drive'
import { children, folderType, type DriveFile } from '../lib/drive/drive'
import { DriveError } from '../lib/drive/driveErrors'
import { accessChange, addFolder, checkPath, isDocument, videoReference, withKey } from '../lib/drive/driveLibrary'
import type { BreakdownAction } from '../lib/breakdown/breakdownActions'
import { tellApart } from '../lib/breakdown/lookalikes'
import { matchesSearch } from '../lib/breakdown/breakdownSearch'
import { downloadText } from '../lib/browser'
import { DamagedDocument } from '../lib/drive/driveDocuments'
import { draftedFiles, hasDraft, newDrafts, takeDraft } from '../lib/drive/driveDraft'
import { leaseName, leasesSupported, trackWrites, tryLease } from '../lib/drive/editLease'
import { beginDocument, finishDocument } from '../lib/drive/driveCreate'
import { fileSlug } from '../lib/breakdown/markdown'
import { exportBreakdown } from '../lib/breakdown/transfer'
import type { DriveReference } from '../lib/breakdown/types'
import { editsAt, stopEdits } from '../composables/driveEdits'
import { checkDraft, deleteInDrive, itemName } from '../composables/deleting'
import { moveInDrive } from '../composables/moving'
import { useTileDrag } from '../composables/tileDrag'
import { ask } from '../composables/confirmation'
import { confirmShared, duplicateInDrive } from '../composables/createInDrive'
import { tell, tellWhile } from '../composables/messages'
import { exceedsVideoLimit, videoLimitLabel } from '../lib/video/videoSize'
import { explain, UserFacingError } from '../lib/userFacingError'
import DragPreview from './DragPreview.vue'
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
import { about, breakdownTitle } from '../lib/wording'

const props = defineProps<{
  workspace: Workspace; selecting?: boolean; search?: string
  /** The connection ended. The workspace stays on screen as last seen, and nothing here asks Drive. */
  lapsed?: boolean
  /** A Local Breakdown is being saved to Drive, into any folder. */
  saving?: boolean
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
const folders = computed(() => files.value.filter(file => file.mimeType === folderType))
const moving = shallowRef<{ item: DriveFile; from: DriveFile[] }>()
const busy = ref(false)
const root = ref<HTMLElement>()
const refreshing = ref(false)
/** Whether the open folder has been shown, now or when it was last visited. */
let listed = false
/** Why the open folder can't be shown. */
const unread = ref('')
/** What the user was told about a listing. A later one that works takes it back. */
let outdated: ReturnType<typeof tell> | undefined
const creating = ref(false)
const recent = target.recent
const locked = computed(() => busy.value || !!props.lapsed)
const menuNote = computed(() => props.lapsed ? 'Reconnect to use these.' : undefined)
const moveNotice = computed(() => moving.value && accessChange(moving.value.from, path.value, !!moving.value.item.ownedByMe))
const searching = computed(() => !!props.search?.trim())
const canCreate = computed(() => folder.value.capabilities?.canAddChildren)

/** What `run` is doing. It never rejects. */
let running: Promise<void> | undefined
/** Does nothing while something else is running, which the controls show by being disabled. */
function run(action: () => Promise<void>, failure?: Failure): Promise<void> {
  if (busy.value) return Promise.resolve()
  return running = perform(action, failure)
}
/**
 * What to say if the reason is unknown, and what it is about. `sent`: whether a change went to Drive. That is
 * news even if this page was left meanwhile. A read that nobody waits for any more isn't.
 */
interface Failure { otherwise: string; about?: string; sent?: () => boolean }
const failed: Failure = { otherwise: 'Drive request failed. Try again.' }
/** Change an item in Drive through the workspace that `action` gets. */
function change(item: DriveFile, action: (through: Workspace) => Promise<void>, start = run) {
  const { workspace, sent } = trackWrites(target)
  return start(() => action(workspace), {
    otherwise: 'The change to “' + itemName(item) + '” is not confirmed. Check Drive before retrying.', about: itemName(item), sent,
  })
}
/** For what the user did while Drive was still answering, such as a drop. */
async function runNext(action: () => Promise<void>, failure?: Failure) {
  while (busy.value) await running
  return run(action, failure)
}
async function perform(action: () => Promise<void>, { otherwise, about: name, sent } = failed) {
  busy.value = true
  try {
    await action()
  } catch (cause) {
    if (sent?.() || !signal.aborted) {
      const text = (!signal.aborted && explain(cause)) || otherwise
      tell(name ? about(name, text) : text, { tone: 'error', signal: target.accountSignal })
    }
  } finally {
    busy.value = false
  }
}

// Only the newest listing request may change the screen.
let latest = 0
async function browse(next: DriveFile[]) {
  creating.value = false
  const request = ++latest
  try {
    await load(next, request)
  } catch (cause) {
    // The user is somewhere else by now, so this failure is not news.
    if (request !== latest || signal.aborted) return
    const reason = explain(cause) ?? 'Check your connection.'
    if (!listed) unread.value = reason
    else if (next.at(-1)!.id !== folder.value.id) {
      tell('“' + next.at(-1)!.name + '” didn’t open. ' + reason, { tone: 'error', signal: target.accountSignal })
    } else {
      outdated = tell('“' + folder.value.name + '” in Google Drive was not refreshed, so what you see may be out of date. ' + reason,
        { tone: 'warning', signal: target.accountSignal })
    }
  }
}
/** The open folder is on screen, as `items`. */
function show(next: DriveFile[], items: DriveFile[]) {
  path.value = next
  files.value = items
  listed = true
  unread.value = ''
}
async function load(next: DriveFile[], request: number) {
  const settle = target.asking()
  await target.returning(next)
  signal.throwIfAborted()
  const checked = await checkPath(drive, next, signal)
  const items = settle(checked.at(-1)!, await children(drive, checked.at(-1)!.id, signal))
  signal.throwIfAborted()
  // A folder that was left still gets its fresh listing remembered for next time.
  if (request !== latest) return target.listed(checked, items)
  outdated?.withdraw()
  show(checked, items)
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
  if (!remembered || busy.value || target.returning(next)) return run(() => browse(next))
  creating.value = false
  show(next, remembered)
  if (!props.selecting) target.browsed(next, remembered, false)
  refreshing.value = true
  const request = browse(next)
  const current = latest
  void request.finally(() => {
    if (current === latest) refreshing.value = false
  })
}

/** Without a connection only visited folders can be shown. */
const visited = (next: DriveFile[]) => !props.lapsed || !!target.remembered(next)
const trail = computed(() => path.value.map((part, i) => ({ name: part.name, place: part.id, disabled: busy.value || !visited(path.value.slice(0, i + 1)) })))
function showRemembered(next: DriveFile[]) {
  show(next, target.remembered(next) ?? [])
  // A reconnect returns to this folder.
  target.browsed(next, files.value, false)
}
watch(() => props.lapsed, () => {
  // Requests end with the connection, and their failures are not news.
  latest++
  refreshing.value = creating.value = false
  unread.value = sharedMessage.value = recentMessage.value = ''
  sharing.value = copying.value = undefined
  cancelDrag()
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
  await addFolder(target, path.value, name, signal)
  signal.throwIfAborted()
  await browse(path.value)
}

/* ---------- Create: a new Breakdown in the open folder, from the section's heading, or for a Video, from its tile. ---------- */
/** Whether a new Breakdown has a folder on screen to go in. */
const canStart = computed(() => !props.selecting && !moving.value && !showRecent.value && documents.value && !!canCreate.value)
const starting = ref(false)
/** The Video that the new Breakdown is for. */
const startingFor = ref<string>()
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
  starting.value = true
  startingFor.value = video?.id
  void run(async () => {
    const fileId = await beginDocument({ ...target, signal }, place, confirmShared(signal), video)
    if (fileId && !signal.aborted) await editNew(fileId)
  }).finally(() => {
    starting.value = false
    startingFor.value = undefined
  })
}
const editNew = (fileId: string) => router.push({ name: 'drive', params: { fileId, screen: 'edit' }, query: { new: '1' } })

/* ---------- Breakdowns with input that Drive never got, such as after closing the tab. They have no tile. ---------- */
const drafts = shallowRef<ReturnType<typeof newDrafts>>([])
const drafted = shallowRef(new Set<string>())
function readDrafts() {
  if (props.selecting) return
  drafts.value = newDrafts(target.account.permissionId)
  drafted.value = draftedFiles(target.account.permissionId)
}
const waitingEdits = (file: DriveFile) => drafted.value.has(file.id) ? 'Has changes that are only on this device.' : undefined
readDrafts()
// Edits are still being saved after their page was left.
watch(editsAt, readDrafts)
window.addEventListener('storage', readDrafts)
onBeforeUnmount(() => window.removeEventListener('storage', readDrafts))
const unfinished = computed(() => moving.value || showRecent.value || !documents.value ? []
  : drafts.value.filter(draft => !files.value.some(file => file.id === draft.doc.id)))
async function discard(id: string): Promise<void> {
  const account = target.account.permissionId
  // This tab can still be saving it, so what the list knew may be out of date.
  const read = () => newDrafts(account).find(draft => draft.doc.id === id)
  const draft = read()
  if (!draft) return readDrafts()
  const { title, doc } = draft
  const name = '“' + breakdownTitle(title) + '”'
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
  await stopEdits(account, id)
  // It was sent, or arrived, while the question was open. Then the answer was about something else.
  if (read()?.doc.hashes.length !== doc.hashes.length) return discard(id)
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

function move() {
  const { item, from } = moving.value!
  void change(item, async through => {
    if (await moveTo(through, item, from, path.value)) moving.value = undefined
  })
}
/** Returns whether it moved. The folder on screen stays, whatever the destination is. */
async function moveTo(through: Workspace, item: DriveFile, from: DriveFile[], to: DriveFile[]) {
  const moved = await moveInDrive(through, item, from, to)
  if (!moved) return false
  if (moved.problem) tell(about(itemName(item), moved.problem), { tone: 'warning', signal: target.accountSignal })
  if (signal.aborted) return true
  // A listing requested before the move was corrected by the Workspace, or will be when it arrives.
  files.value = target.remembered(path.value) ?? files.value
  return true
}

/* ---------- dragging a tile, through folders if it is held over them ---------- */
/** The folder that opens during the drag. It can still be loading. */
let wanted: DriveFile[] | undefined
/** Leave whatever opened during the drag, also if it is still loading. */
function returnTo(from: DriveFile[]) {
  latest++
  wanted = undefined
  refreshing.value = false
  showRemembered(from)
}
/** `seen`: the version that the tile showed when it was picked up. */
interface Held { item: DriveFile; from: DriveFile[]; seen?: string }
const { dragged, point, bin, overBin, cancel: cancelDrag } = useTileDrag<Held, DriveFile[]>(root, {
  item(id) {
    if (locked.value || props.selecting || moving.value || searching.value) return
    const item = files.value.find(file => file.id === id)
    if (!item) return
    creating.value = false
    return { name: itemName(item), item: { item, from: path.value, seen: shownVersion(item) } }
  },
  place(key, { item }) {
    const index = path.value.findIndex(({ id }) => id === key)
    const next = index < 0 ? [...path.value, ...folders.value.filter(({ id }) => id === key)] : path.value.slice(0, index + 1)
    if (next.length === path.value.length || key === item.id || !next.at(-1)!.capabilities?.canAddChildren) return
    return { key, path: next }
  },
  async open(next) {
    wanted = next
    while (busy.value) await running
    if (wanted !== next || signal.aborted) return
    await navigate(next)
  },
  drop({ item, from }, into = path.value) {
    // Dropped somewhere else than in the folder that is still loading, so that one doesn't open any more.
    if (wanted && wanted.at(-1)!.id !== path.value.at(-1)!.id && wanted.at(-1)!.id !== into.at(-1)!.id) {
      latest++
      wanted = undefined
    }
    if (into.at(-1)!.id === from.at(-1)!.id) return
    void change(item, async through => {
      if (!await moveTo(through, item, from, into)) returnTo(from)
    }, runNext).then(settled)
  },
  deletable: ({ item }) => isDocument(item) ? !hiddenActions(item, true).includes('delete')
    : !!item.capabilities?.canTrash && !(item.mimeType === folderType && props.saving),
  remove({ item, from, seen }) {
    // A folder that is still loading doesn't open any more.
    returnTo(from)
    void change(item, async through => {
      if (item.mimeType === folderType && props.saving) throw new UserFacingError(staysDuringSave)
      await (isDocument(item) ? removeDocument(through, item, seen) : remove(through, item))
    }, runNext).then(settled)
  },
  cancel: ({ from }) => returnTo(from),
})
/** Another tab, or an answer that arrives during the drag, can take the item away. */
watch(files, now => {
  const held = dragged.value?.item
  if (held && path.value.at(-1)!.id === held.from.at(-1)!.id && !now.some(({ id }) => id === held.item.id)) cancelDrag()
}, { flush: 'sync' })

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
/** Told, if there is an older list to look at. Without one, its place on the page says it. */
const sharedMessage = ref('')
tellWhile(() => sharedMessage.value && sharedFiles.value.length ? sharedMessage.value : '', () => ({ tone: 'warning', signal: target.accountSignal }), { key: 'shared' })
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
tellWhile(() => showRecent.value && recent.value.length ? recentMessage.value : '', () => ({ tone: 'warning', signal: target.accountSignal }), { key: 'recent' })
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
  show(path.value, target.files)
  target.documents.show(files.value)
} else void navigate(path.value)
// Discovery can confirm a newer root listing after a remembered one was shown.
watch(target.listing, () => {
  if (!props.selecting && !busy.value && !moving.value) {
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
const address = (file: DriveFile, from?: 'shared') => ({ name: 'drive', params: { fileId: file.id }, query: { ...(from && { from }) } })
const isOpening = (file: DriveFile, from?: 'shared') => !!props.opening && router.resolve(address(file, from)).fullPath === props.opening

/* ---------- search: the tiles on screen. Folders stay, because what is inside them isn't searched. ---------- */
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

/** Rights as last listed. Drive decides again when an action runs. */
function hiddenActions({ capabilities }: DriveFile, movable: boolean) {
  return [
    ...(capabilities?.canEdit ? [] : ['open'] as const),
    ...(capabilities?.canEdit && capabilities.canTrash ? [] : ['delete'] as const),
    ...(movable ? [] : ['move'] as const),
  ]
}

async function act(action: BreakdownAction, listed: DriveFile, from?: 'shared') {
  const file = withKey(listed, target.known.get(listed.id))
  const visit = (screen?: 'edit' | 'print') => router.push({ name: 'drive', params: { fileId: file.id, screen }, query: { ...(from && { from }) } })
  if (action === 'open') return visit('edit')
  if (action === 'view') return visit()
  if (action === 'print') return visit('print')
  if (action === 'move') return startMove(listed)
  if (action === 'delete') {
    const seen = shownVersion(file)
    await change(listed, through => removeDocument(through, listed, seen))
    return settled()
  }
  await run(async () => {
    if (action === 'duplicate' && file.ownedByMe) {
      await duplicateInDrive(target, file, signal)
      if (signal.aborted) return
      files.value = target.remembered(path.value) ?? files.value
      return readDrafts()
    }
    checkDraft(target, file)
    if (action === 'duplicate') {
      copying.value = file
      return
    }
    const current = await target.documents.read(file, true)
    signal.throwIfAborted()
    if (action === 'export') {
      downloadText(fileSlug(current.breakdown.title) + '.json', JSON.stringify(exportBreakdown(current.breakdown), null, 2), 'application/json')
    } else if (action === 'share') sharing.value = { file: current.file, video: videoReference(current.breakdown, videoKeys) }
  }, { ...failed, about: itemName(file) })
  await settled()
}
/** What the tile shows. A fresh read replaces it. */
const shownVersion = (file: DriveFile) => target.documents.revision(file.id) ?? file.sha256Checksum
/** Delete a Breakdown if Drive still has the version that the user saw. */
async function removeDocument(through: Workspace, listed: DriveFile, seen: string | undefined) {
  const file = withKey(listed, target.known.get(listed.id))
  checkDraft(target, file)
  const current = await target.documents.read(file, true).catch(cause => {
    // Nobody can read it, but it can be deleted. Its checksum is compared with Drive's before that.
    if (cause instanceof DamagedDocument) return undefined
    throw cause
  })
  signal.throwIfAborted()
  if (current && (!seen || seen !== current.file.sha256Checksum)) {
    throw new UserFacingError('“' + file.name + '” changed in Drive since this page loaded it, so it was not deleted. '
      + (found(listed) ? 'Its tile is up to date now. Check it, then delete it again.'
        : 'It no longer matches your search. Clear the search to check it.'))
  }
  await remove(through, current?.file ?? { ...file, sha256Checksum: seen })
}
const staysDuringSave = 'It can’t be deleted while a Breakdown is being saved to Google Drive.'
/** If the focus was on a tile that is gone, keep it in the library. */
async function settled() {
  await nextTick()
  if (document.activeElement === document.body) root.value?.focus({ preventScroll: true })
}

async function remove(through: Workspace, file: DriveFile) {
  await deleteInDrive(through, file, signal)
  // A listing requested before the deletion must not bring the tile back.
  latest++
  refreshing.value = false
  files.value = files.value.filter(item => item.id !== file.id)
}
/** A folder or a file that isn't a Breakdown. */
async function removeListed(file: DriveFile) {
  await change(file, through => remove(through, file))
  await settled()
}

function startMove(item: DriveFile) {
  creating.value = false
  moving.value = { item, from: path.value }
}

const isDragged = (file: DriveFile) => dragged.value?.item.item.id === file.id

function openLibrary(root: DriveFile) {
  showRecent.value = false
  void navigate([root])
}
</script>

<template>
  <div ref="root" class="library" tabindex="-1">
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
    <template v-if="showRecent">
      <DriveRecent :files="shownRecent" :opening="opening" />
      <p v-if="!recent.length" class="empty-state">{{ recentMessage ? 'Your recent Breakdowns can’t be shown, because Google Drive didn’t answer. Open this tab again to retry.' : 'No recent Breakdowns available.' }}</p>
      <p v-else-if="!shownRecent.length" class="empty-state" role="status">No recent Breakdowns match “{{ search }}”.</p>
    </template>
    <template v-else>
      <MoveBar v-if="moving" :name="moving.item.name" :busy="busy" :allowed="!!canCreate && moving.from.at(-1)?.id !== folder.id"
        :notice="moveNotice || undefined" @move="move" @cancel="moving = undefined" />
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
          <span><strong>{{ breakdownTitle(draft.title) }}</strong> <span class="muted">{{ draft.doc.hashes.length ? 'Not confirmed in Drive' : 'Not in Drive yet' }}</span></span>
          <button class="small" :disabled="locked" :aria-label="'Open ' + breakdownTitle(draft.title)" @click="editNew(draft.doc.id)">Open</button>
          <button class="small quiet" :disabled="locked" :aria-label="'Discard ' + breakdownTitle(draft.title)" @click="run(() => discard(draft.doc.id))">Discard</button>
        </li>
      </ul>
      <ul v-if="folders.length || path.length > 1" class="folders">
        <FolderTile v-if="path.length > 1" key="up" up :name="path.at(-2)!.name" :data-place="path.at(-2)!.id"
          :disabled="busy || !visited(path.slice(0, -1))" @open="navigate(path.slice(0, -1))" />
        <FolderTile v-for="file in folders" :key="file.id" :name="file.name" :data-drag="file.id" :data-place="file.id" :class="{ 'being-dragged': isDragged(file) }"
          :disabled="busy || moving?.item.id === file.id || !visited([...path, file])" @open="navigate([...path, file])">
          <ItemMenu v-if="!moving && !selecting" :name="file.name" :busy="locked" :note="menuNote" :keep="!file.capabilities?.canTrash"
            :stays="saving ? staysDuringSave : undefined" @move="startMove(file)" @delete="removeListed(file)" />
        </FolderTile>
      </ul>
      <ul v-if="!moving && shownItems.length" class="grid" :class="{ videos: !documents && !selecting }">
        <template v-for="file in shownItems" :key="file.id">
          <BreakdownCard v-if="documents && isDocument(file)" :to="address(file)" :opening="isOpening(file)" :data-drag="file.id" :class="{ 'being-dragged': isDragged(file) }"
            :file-name="file.name" :breakdown="preview(file)" :detail="itemDetails.get(file.id)" :waiting="waitingEdits(file)">
            <BreakdownMenu place="drive" :name="file.name" :busy="locked" :note="menuNote" :hidden="hiddenActions(file, true)" @choose="act($event, file)" />
          </BreakdownCard>
          <li v-else-if="selecting" class="tile">
            <button class="file" :disabled="busy || exceedsVideoLimit(Number(file.size))" @click="emit('select', file)">
              <DriveThumbnail :file="file" compact />
              <span>{{ file.name }}<small v-if="exceedsVideoLimit(Number(file.size))">Over {{ videoLimitLabel }}</small></span>
            </button>
          </li>
          <li v-else class="panel footer-tile video-tile" :data-drag="file.id" :class="{ 'being-dragged': isDragged(file) }">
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
              <ItemMenu :name="file.name" :busy="locked" :note="menuNote" :keep="!file.capabilities?.canTrash" @move="startMove(file)" @delete="removeListed(file)" />
            </div>
          </li>
        </template>
      </ul>
      <div v-else-if="unread && !busy" class="empty-state">
        <p>“{{ folder.name }}” can’t be shown right now. {{ unread }}</p>
        <button :disabled="locked" @click="reload"><FontAwesomeIcon :icon="faRotateRight" /> Retry</button>
      </div>
      <p v-else-if="!items.length && !folders.length && !busy && !moving" class="empty-state">
        <template v-if="selecting">No Videos here yet. Upload one or browse Drive.</template>
        <template v-else>
          No files in your Drive folder “{{ folder.name }}” yet.
          <template v-if="!documents && path.length === 1">Videos you add to a Breakdown appear here.</template>
          <template v-if="canStart && !lapsed">
            Choose Create to start a Breakdown here{{ path.length === 1 ? ', or save one from this browser with Save to Google Drive' : '' }}.
          </template>
        </template>
      </p>
      <section v-if="showShared && (shownShared.length || (sharedMessage && !sharedFiles.length))" class="shared">
        <h3><FontAwesomeIcon :icon="faUserGroup" /> Shared with you</h3>
        <p v-if="sharedMessage && !sharedFiles.length" class="muted">{{ sharedMessage }}</p>
        <ul class="grid">
          <BreakdownCard v-for="file in shownShared" :key="file.id" :to="address(file, 'shared')" :opening="isOpening(file, 'shared')"
            :file-name="file.name" :breakdown="preview(file)" :detail="sharedDetails.get(file.id)" :waiting="waitingEdits(file)">
            <BreakdownMenu place="drive" :name="file.name" :busy="locked" :note="menuNote" :hidden="hiddenActions(file, false)" @choose="act($event, file, 'shared')" />
          </BreakdownCard>
        </ul>
      </section>
    </template>
    <DragPreview :name="dragged?.name" :point="point" :bin="bin" :over-bin="overBin" />
  </div>
</template>

<style scoped>
.shared h3 { display: flex; align-items: center; gap: 9px; margin: 24px 0 12px; font-size: 17px; }
.shared h3 svg { color: var(--accent); }
.library { min-width: 0; overflow-wrap: anywhere; outline: none; }
.tabs, .tools, .icons { display: flex; align-items: center; }
.tabs { gap: 20px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
.tabs button { background: transparent; border: 0; }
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
