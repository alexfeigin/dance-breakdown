<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, provide, ref, shallowRef, watch } from 'vue'
import { useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ask } from '../composables/confirmation'
import { during, tell, tellWhile } from '../composables/messages'
import { driveSession, type Workspace } from '../composables/drive'
import { openBreakdownKey, type OpenBreakdown, type Screen, type VideoWay } from '../composables/openBreakdown'
import { AccessLost, MissingFile } from '../lib/driveErrors'
import { openDocument } from '../lib/driveDocuments'
import { finishDocument, newDocument, type Created } from '../lib/driveCreate'
import { restriction } from '../lib/driveCopy'
import { checkVideo, downloadVideo, recordingChanged, type PlayingVideo } from '../lib/driveVideo'
import { useDriveEditing } from '../composables/driveEditing'
import { useDriveSync } from '../composables/driveSync'
import { confirmShared, duplicateInDrive, tellExposed } from '../composables/createInDrive'
import { hasDraft, peekDraft } from '../lib/driveDraft'
import { leasedWorkspace, leasesSupported, trackWrites } from '../lib/editLease'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowLeft, faArrowUpRightFromSquare, faCloud, faCopy, faEye, faFloppyDisk,
  faFilm, faFolderOpen, faKey, faLock, faPen, faRotateRight, faShareNodes, faUserGroup,
} from '@fortawesome/free-solid-svg-icons'
import SaveStatus from '../components/SaveStatus.vue'
import SaveCopy from '../components/SaveCopy.vue'
import DriveShare from '../components/DriveShare.vue'
import { driveUrl, linkedFiles } from '../lib/driveSharing'
import DriveVideoDialog from '../components/DriveVideoDialog.vue'
import { changeVideo, checkPath, chosenVideo, videoReference, type NewVideo, type VideoKeys } from '../lib/driveLibrary'
import { carryOut, type Ending } from '../composables/driveWork'
import { tellVideoWaits, videoWork } from '../composables/uploadVideo'
import { deleteInDrive, itemName, offerUnusedVideo } from '../composables/deleting'
import { timings } from '../lib/timings'
import type { Breakdown, DriveReference } from '../lib/types'
import type { VideoWork } from '../lib/workStore'
import { VideoTooLarge } from '../lib/videoSize'
import { about } from '../lib/wording'
import { explain, UserFacingError } from '../lib/userFacingError'
import BreakdownWatchView from './BreakdownWatchView.vue'
import BreakdownEditorView from './BreakdownEditorView.vue'
import BreakdownCutView from './BreakdownCutView.vue'
import BreakdownPrintView from './BreakdownPrintView.vue'

const router = useRouter()
const props = defineProps<{ fileId: string; screen?: string }>()
/** The mode underneath stays for the way back. */
const printing = computed(() => props.screen === 'print')
const { workspace, lapsed, prepare, connect, switchAccount, connecting, cancel } = driveSession
prepare()
type Mode = Exclude<Screen, 'print'>
const screens = { view: BreakdownWatchView, edit: BreakdownEditorView, cut: BreakdownCutView }
/** What the address asks for. */
const requested = computed<Mode>(() => props.screen === 'edit' || props.screen === 'cut' ? props.screen : 'view')
/** What is on screen. Edit and Cut need the right to edit, and that no other tab does. */
const mode = ref<Mode>('view')
const video = shallowRef<{ url: string; name: string; identity: PlayingVideo }>()
const mediaStatus = ref('')
const mediaFailed = ref<'access' | 'playback' | 'size'>()
/** How opening the Breakdown goes, or why it isn't on screen. */
const status = ref('')
/** The lifetime of the account whose Breakdown is on this page, also while another account is connected. Set when it is opened. */
let accountSignal: AbortSignal | undefined
/** What messages call this Breakdown. */
const fileName = () => itemName(documentFile.value!)
/** Something here didn't work. Without a Breakdown on screen, the page itself says it. */
function fail(message: string) {
  if (documentFile.value) tell(about(fileName(), message), { tone: 'error', signal: accountSignal })
  else status.value = message
}
/** What **Keep both** said after the user cancelled it. That isn't an error. */
const stopped = ref('')
const choosing = ref(false)
const sharing = ref<'share' | 'replacement'>()
const copying = ref(false)
// Save locally joins the transfer that playback uses, so it follows the same caching choice.
const persisted = ref(true)
const link = computed(() => linkedFiles(props.fileId, router.currentRoute.value.query))
const documentRef = computed(() => link.value.document)
// Files chosen in Google Picker on this page, newest first. They belong to the account that chose them.
const approved = shallowRef<{ account?: string; files: DriveReference[] }>({ files: [] })
const approvedHere = () => approved.value.account === workspace.value?.account.permissionId ? approved.value.files : []
const videoKeys = computed<VideoKeys>(() => ({ picked: approvedHere(), link: link.value.video }))
/** The Video this Breakdown uses now, with the key every request for it needs. */
const linked = computed(() => breakdown.value && videoReference(breakdown.value, videoKeys.value))
const videoRevision = ref(0)
const opening = ref(false)
const managing = ref(false)
const resolving = ref(false)
const cuts = (item: Breakdown) => JSON.stringify(item.patterns.map(segment => [segment.id, segment.timestamp]))
const sync = useDriveSync((before, after) => {
  const videoChanged = JSON.stringify(before.video) !== JSON.stringify(after.video)
  // The Cut session's cursor and undo stack refer to specific Segment indices.
  if (mode.value === 'cut' && (videoChanged || cuts(before) !== cuts(after))) void fallBack('edit')
  if (videoChanged) {
    release()
    position = 0
    videoRevision.value++
    void loadVideo()
  }
}, leasesSupported())
const { absent, conflict, deciding, keeping, unavailableDraft } = sync
const { breakdown, file: documentFile, editable, dirty, owner, durable, saving, save, failure, warning, refreshError } = sync
const recovery = computed(() => !documentFile.value && !opening.value && !dirty.value && !unavailableDraft.value)
watch(documentFile, file => {
  if (!file) {
    sharing.value = undefined
    copying.value = false
    release()
  }
})
watch(documentFile, (file, before) => {
  if (file && before && file.id === before.id && file.name !== before.name) workspace.value?.renamed(file)
}, { flush: 'sync' })
/** Drive has the file of a new Breakdown now. */
function created({ file, path, exposed }: Created) {
  const target = workspace.value!
  const account = target.account.permissionId
  finishDocument(account, file.id)
  if (path.length) target.added(file, path)
  target.opened(file)
  viewedBy.add(account)
  target.viewed(file)
  if (exposed) tellExposed(target, file)
  // While leaving, this would cancel the way out.
  if (!leaving) void dropNew()
}
watch(editable, allowed => {
  if (!allowed) {
    choosing.value = false
    void fallBack('view')
  }
})
/** Someone else's unsaved edits are on this page: another account is connected, or was last. */
const wrongAccount = computed(() => dirty.value && owner.value !== (workspace.value?.account.permissionId ?? lapsed.value?.account))
/** After a reload, edits that wait in this browser for the account to reconnect. */
const storedDraft = computed(() => {
  if (workspace.value || !lapsed.value) return false
  try {
    return !!peekDraft(lapsed.value.account, props.fileId).breakdown
  } catch {
    // Unreadable storage is no reason to promise anything.
    return false
  }
})
/** Why the Breakdown isn't on screen. */
const disconnected = computed(() => {
  if (wrongAccount.value) {
    return durable.value ? 'Reconnect the original account to recover edits.'
      : 'Your unsaved edits are only in this tab. Keep it open and reconnect the original account.'
  }
  if (dirty.value || storedDraft.value) {
    return !dirty.value || durable.value ? 'Your unsaved edits are kept in this browser.' : 'Your unsaved edits are only in this tab. Keep it open.'
  }
  return lapsed.value ? 'Reconnect to open this Breakdown.' : 'Connect to open this Drive Breakdown.'
})
/* What syncing has to say. The page keeps showing the state, such as **Unsaved edits**. */
const lastingly = (kind: string) => ({ key: props.fileId + ' ' + kind })
const told = (tone: 'info' | 'warning' | 'error') => () => ({ tone, signal: accountSignal, about: documentFile.value && accountSignal && fileName() })
const keptWhere = () => !dirty.value || conflict.value ? '' : durable.value ? ' Your edits are kept in this browser.' : ' Your edits are only in this tab, so keep it open.'
const saveProblem = tellWhile(() => documentFile.value && failure.value ? failure.value + keptWhere() : '',
  () => told(failure.value === stopped.value ? 'warning' : 'error')(), { ...lastingly('save'), lasts: () => saving.value })
tellWhile(() => documentFile.value ? refreshError.value : '', told('warning'), lastingly('refresh'))
tellWhile(() => warning.value, told('warning'), lastingly('draft'))
/** Why the Breakdown isn't on screen, or that it is on its way. */
const news = computed(() => failure.value || refreshError.value || status.value)
const lifetime = new AbortController()
let position = 0
const editing = useDriveEditing(sync, {
  fileId: props.fileId,
  workspace,
  busy: () => managing.value,
  idle: () => mode.value === 'view' && !dirty.value && !saving.value && !managing.value && !opening.value && !resolving.value,
  stopped() {
    // Its draft says that it is new, until the other tab creates it.
    if (absent.value && hasDraft(owner.value, props.fileId)) finishDocument(owner.value, props.fileId)
    choosing.value = false
    void fallBack('view')
    if (!documentFile.value && workspace.value && !opening.value) void open()
  },
})
const { lease, moved, frozen, notice } = editing
tellWhile(() => notice.value, told('warning'), lastingly('notice'))
tellWhile(() => moved.value && documentFile.value ? 'Editing moved to another tab.' : '', told('info'), lastingly('moved'))
/** The user asks for a save, so a failure is news again, also if it is the same one. */
function saveNow() {
  saveProblem.again()
  void editing.claim(save)
}
/** For work that needs the lease. Ends when another tab takes it over. */
const leased = (signal: AbortSignal) => lease.value ? AbortSignal.any([signal, lease.value.signal]) : signal

/** Show what the address asks for, if that is possible. Otherwise the address changes to what is shown. */
async function follow() {
  if (printing.value || !documentFile.value) return
  choosing.value = false
  // Moving on to View mode also ends the wait for another tab.
  if (requested.value === 'view') editing.cancel()
  if (requested.value === 'view' || mode.value !== 'view') {
    mode.value = requested.value
    return
  }
  if (editing.waiting.value) return
  // The user can go elsewhere while another tab hands over.
  await editing.claim(() => { if (editable.value) mode.value = requested.value })
  if (mode.value === 'view') await fallBack('view')
}
watch(() => props.screen, follow)
/** The screen in the address can't be shown any more. Without the Breakdown it stays there, for when that is back. */
async function fallBack(to: Mode) {
  mode.value = to
  // A question of the screen that goes would keep the page where it is.
  await nextTick()
  if (lifetime.signal.aborted || printing.value || !documentFile.value || requested.value === to) return
  await router.replace(address(to))
}

const needsSave = computed(() => dirty.value || saving.value || !!absent.value)
/** Why the Video can't be changed yet. Its button shows this, and says it when it is used anyway. */
const videoWaits = computed(() => {
  // A new one gets its Video with the first save.
  if (!needsSave.value || (absent.value && !saving.value)) return ''
  return saving.value ? 'Saving. Try again in a moment.' : 'Save your edits first.'
})
function chooseVideo(pause: () => void) {
  if (videoWaits.value) return tell(videoWaits.value)
  pause()
  choosing.value = true
}
/** What the user can do about a Video that isn't playing. */
function videoWays(): VideoWay[] {
  const href = driveLink.value
  const failed = mediaFailed.value
  const retry = (persist?: boolean) => { if (!managing.value) void loadVideo(persist) }
  return [
    ...failed === 'access' ? [
      { label: 'Request access', icon: faArrowUpRightFromSquare, primary: true, href },
      { label: 'Authorize Video', icon: faKey, run: () => void authorize('video') },
      { label: 'Browse Drive', icon: faFolderOpen, run: () => void authorize('video', true) },
    ] : [{ label: 'Open Video in Drive', href }],
    ...failed && failed !== 'size' ? [{ label: 'Retry Video', icon: faRotateRight, run: retry }] : [],
    ...failed === 'playback' ? [{ label: 'Retry without caching', run: () => retry(false) }] : [],
  ]
}
const address = (to: Screen) => ({
  name: 'drive', params: { fileId: props.fileId, screen: to === 'view' ? undefined : to }, query: router.currentRoute.value.query,
})
const view: OpenBreakdown = {
  get accountSignal() { return accountSignal },
  get breakdown() { return breakdown.value! },
  get editable() { return editable.value },
  get canDelete() { return !!documentFile.value?.capabilities?.canTrash },
  get unavailable() {
    if (documentFile.value?.ownedByMe) return { duplicate: duplicating.value ? 'It is being duplicated.' : undefined }
    // **Save a copy** makes one of the version in Drive.
    return { duplicate: needsSave.value ? 'Save changes first' : undefined }
  },
  // A version from another device is a new object with the same IDs.
  segmentKey: segment => segment.id,
  editingTitle(typing) { (typing ? sync.pause : sync.resume)() },
  duplicate() { void duplicate() },
  startInTitle() {
    const start = titleRequested
    titleRequested = false
    return start
  },
  remove() { void editing.claim(remove) },
  startAt: () => position,
  get back() { return mode.value },
  address,
  go(next, time) {
    position = time ?? 0
    // Already asked for, and then taken away.
    if (next === requested.value && !printing.value && next !== mode.value) void follow()
    else void router.push(address(next))
  },
  video: {
    get source() { return video.value && { url: video.value.url, name: video.value.name, note: 'Playing from Drive' } },
    get problem() { return mediaStatus.value ? { text: mediaStatus.value, ways: videoWays() } : undefined },
    failed(url) {
      if (url !== video.value?.url) return
      release()
      mediaStatus.value = 'Playback failed. Retry Video or try another format in Drive.'
      mediaFailed.value = 'playback'
    },
  },
}
provide(openBreakdownKey, view)
const duplicating = ref(false)
async function duplicate() {
  const target = workspace.value
  const file = documentFile.value
  if (!target || !file || !breakdown.value || wrongAccount.value || duplicating.value) return
  // Its folder and Video belong to someone else, so the user chooses what to do about them.
  if (!file.ownedByMe) return startCopy()
  duplicating.value = true
  try {
    const id = await duplicateInDrive(target, file, lifetime.signal, JSON.parse(JSON.stringify(breakdown.value)), absent.value?.doc)
    if (id && !lifetime.signal.aborted && !target.signal.aborted) await router.push({ name: 'drive', params: { fileId: id, screen: 'edit' } })
  } catch (cause) {
    tell(about(itemName(file), explain(cause) ?? 'It was not duplicated. Check your connection and try again.'), { tone: 'error', signal: target.accountSignal })
  } finally {
    duplicating.value = false
  }
}
function startCopy() {
  sync.invalidateRead()
  copying.value = true
}

/** A new Breakdown starts in its title. */
let titleRequested = false
/** Drive has the file, so it isn't new any more. */
async function dropNew() {
  const { new: begun, ...query } = router.currentRoute.value.query
  if (begun) await router.replace({ query })
}

let playback: AbortController | undefined
function release() {
  playback?.abort()
  mediaFailed.value = undefined
  mediaStatus.value = ''
  if (video.value) URL.revokeObjectURL(video.value.url)
  video.value = undefined
}
/** A new Breakdown was sent, and Drive's answer didn't arrive. It may be there. */
const unconfirmed = () => !!absent.value?.doc.hashes.length
let leaving = false
async function confirmLeave() {
  if (!dirty.value) return true
  leaving = true
  // The title is often the last thing typed. Its save has only just begun.
  if (workspace.value && !wrongAccount.value && !failure.value && !conflict.value) await sync.settle(5000)
  const left = !dirty.value || await ask({
    title: 'Leave with unsaved Drive edits?',
    message: durable.value ? absent.value ? (unconfirmed() ? 'Google Drive hasn’t confirmed it.' : 'It isn’t in Google Drive yet.')
        + ' You can go on with it from the Google Drive section in this browser.'
      : 'Reopen this Breakdown with the same account in this browser to retry saving.'
      : 'These edits could not be stored. Leaving will lose them.',
    action: 'Leave', destructive: !durable.value,
  })
  leaving = left
  return left
}
function warn(event: BeforeUnloadEvent) {
  if (dirty.value && !durable.value) event.preventDefault()
}
function refresh() {
  if (!document.hidden && !managing.value && !sharing.value && !copying.value && !choosing.value) void sync.refresh()
}
let foreground: AbortController | undefined
async function resume() {
  foreground?.abort()
  if (document.hidden) return
  refresh()
  const target = workspace.value
  const ref = linked.value
  if (!target || !video.value || !playback || !ref) return
  foreground = new AbortController()
  const signal = AbortSignal.any([target.signal, playback.signal, foreground.signal])
  try {
    const file = await checkVideo(target, ref, signal)
    if (!signal.aborted && recordingChanged(video.value.identity, file)) {
      void loadVideo()
    }
  } catch (cause) {
    if (!signal.aborted) videoFailure(cause)
  }
}
function reconnect() {
  if (!workspace.value || wrongAccount.value || opening.value || managing.value || deciding.value) return
  if (!documentFile.value) void open()
  else sync.reconnect()
}
const poll = setInterval(refresh, timings.checkDrive)
document.addEventListener('visibilitychange', resume)
window.addEventListener('online', reconnect)
window.addEventListener('beforeunload', warn)
onBeforeRouteLeave(confirmLeave)
onBeforeRouteUpdate((to, from) => to.params.fileId === from.params.fileId || confirmLeave())
onBeforeUnmount(() => {
  sync.stop()
  clearInterval(poll)
  document.removeEventListener('visibilitychange', resume)
  window.removeEventListener('online', reconnect)
  lifetime.abort()
  release()
  window.removeEventListener('beforeunload', warn)
})

async function loadVideo(persist = true) {
  const target = workspace.value
  const ref = linked.value
  // A handout needs no recording. It loads on the way back.
  if (!target || wrongAccount.value || !ref || printing.value) return
  release()
  playback = new AbortController()
  persisted.value = persist
  const signal = AbortSignal.any([target.signal, lifetime.signal, playback.signal])
  mediaStatus.value = 'Preparing Video…'
  try {
    const result = await downloadVideo(target, ref, signal, text => {
      if (!signal.aborted) mediaStatus.value = text
    }, persist)
    signal.throwIfAborted()
    video.value = { url: URL.createObjectURL(result.data), name: result.name, identity: result.identity }
    mediaStatus.value = ''
  } catch (cause) {
    if (!signal.aborted) videoFailure(cause)
  }
}

watch(printing, now => {
  if (!now && !video.value && !mediaStatus.value && documentFile.value) void loadVideo()
})

function videoFailure(cause: unknown) {
  release()
  if (cause instanceof VideoTooLarge) {
    mediaStatus.value = cause.playbackMessage
    mediaFailed.value = 'size'
    return
  }
  mediaStatus.value = explain(cause) ?? 'Video unavailable. Check your connection.'
  mediaFailed.value = cause instanceof AccessLost ? 'access' : 'playback'
}

// A reconnect or retry reads the Breakdown again, but the user opened it once.
const viewedBy = new Set<string>()
/** Accounts that had this Breakdown in their library before Drive stopped finding it. */
const lostBy = new Set<string>()
/** A Breakdown that Drive has no file for yet. The first save with input creates it, from this page. */
async function openNew(target: NonNullable<typeof workspace.value>, { doc, file, breakdown: initial }: NonNullable<ReturnType<typeof newDocument>>, signal: AbortSignal) {
  opening.value = true
  status.value = ''
  mode.value = 'view'
  try {
    const got = await editing.forNew(target, signal)
    signal.throwIfAborted()
    // The tab that handed over can have sent or created it while this one waited.
    const now = newDocument(target.account.permissionId, props.fileId)
    if (!now) {
      const path = await checkPath(target.drive, doc.path, signal).catch(() => [])
      signal.throwIfAborted()
      await open()
      if (documentFile.value && path.length) target.added(documentFile.value, path)
      return
    }
    doc = now.doc
    sync.start(target, signal, { file, breakdown: initial }, got, {
      doc, created,
      confirmShared: confirmShared(signal),
    })
    titleRequested = !!router.currentRoute.value.query.new && !dirty.value
    void follow()
    void loadVideo()
  } catch (cause) {
    if (!signal.aborted) fail(explain(cause) ?? 'Could not open this Breakdown. Retry.')
  } finally {
    if (!signal.aborted) opening.value = false
  }
}
async function open(selection?: DriveReference) {
  copying.value = false
  sharing.value = undefined
  choosing.value = false
  release()
  sync.stop()
  editing.cancel()
  if (!dirty.value) editing.release()
  position = 0
  const target = workspace.value
  opening.value = false
  if (!target || wrongAccount.value) return
  accountSignal = target.accountSignal
  const signal = AbortSignal.any([target.signal, lifetime.signal])
  const begun = newDocument(target.account.permissionId, props.fileId)
  if (begun) return openNew(target, begun, signal)
  opening.value = true
  mediaStatus.value = ''
  mediaFailed.value = undefined
  // Someone else's notes wait for Drive to confirm access, whether or not the shared list names them.
  const requireLive = !!selection || !!documentRef.value.resourceKey || target.shared.value.some(item => item.id === props.fileId)
    || target.documents.borrowed(props.fileId)
    || ['recent', 'shared'].includes(String(router.currentRoute.value.query.from))
  const cached = !requireLive && target.documents.preview(props.fileId)
  const showCached = cached && !dirty.value
  if (showCached) breakdown.value = structuredClone(cached)
  status.value = showCached ? 'Checking for updates…' : 'Opening Breakdown…'
  if (showCached && cached.video?.kind === 'drive') status.value += ' Preparing Video…'
  documentFile.value = undefined
  mode.value = 'view'
  const account = target.account.permissionId
  const source = target.known.get(props.fileId) ?? [...target.files, ...target.recent.value].find(item => item.id === props.fileId)
  try {
    let result = await target.documents.read({
      id: props.fileId, resourceKey: selection?.resourceKey ?? documentRef.value.resourceKey ?? source?.resourceKey,
    }, requireLive)
    signal.throwIfAborted()
    const before = lease.value
    const current = await editing.forDraft(target, signal)
    // The tab that left the draft may have saved since the read.
    if (current && current !== before) result = await openDocument(target.drive, result.file, signal, result)
    signal.throwIfAborted()
    sync.start(target, signal, result, lease.value)
    target.opened(result.file)
    lostBy.delete(account)
    if (!viewedBy.has(account)) {
      viewedBy.add(account)
      target.viewed(result.file)
    }
    status.value = ''
    void dropNew().then(follow)
    void loadVideo()
  } catch (cause) {
    if (signal.aborted) return
    // Begun and left without input. Nothing was ever created.
    if (cause instanceof MissingFile && router.currentRoute.value.query.new && !hasDraft(account, props.fileId)) {
      void router.replace('/')
      return
    }
    sync.unavailable(account, props.fileId)
    target.openFailed(props.fileId, cause)
    // Drive gives the same 404 for a link that was never approved, so say this only about a known Breakdown.
    if (cause instanceof MissingFile && source) lostBy.add(account)
    fail(cause instanceof MissingFile && lostBy.has(account) ? 'This Breakdown is no longer available to you.'
      : explain(cause) ?? 'Could not open this Breakdown. Check your connection and retry.')
  } finally {
    if (!signal.aborted) opening.value = false
  }
}
watch(workspace, () => open(), { immediate: true })

async function resolveDraft(action: 'discard' | 'overwrite') {
  const target = workspace.value
  if (!target || wrongAccount.value || resolving.value) return
  resolving.value = true
  try {
    if (unavailableDraft.value && editing.exclusive) {
      const current = await editing.forDraft(target, target.signal)
      if (!current) {
        notice.value = 'Another tab is editing this Breakdown. Discard the draft there.'
        return
      }
      sync.unavailable(target.account.permissionId, props.fileId, current)
    }
    const sent = unconfirmed()
    await askToResolve(target, action)
    if (sent && absent.value && !dirty.value) {
      // Its ID may belong to a file that stays in Drive. Nothing typed after this may go there.
      finishDocument(target.account.permissionId, props.fileId)
      await router.replace('/')
      return
    }
    if (!documentFile.value && !dirty.value && hasDraft(target.account.permissionId, props.fileId)) {
      sync.unavailable(target.account.permissionId, props.fileId)
    }
  } catch (cause) {
    if (!target.signal.aborted) throw cause
  } finally {
    resolving.value = false
  }
}
function askToResolve(target: NonNullable<typeof workspace.value>, action: 'discard' | 'overwrite') {
  const overwrite = action === 'overwrite'
  const label = overwrite ? 'Replace Drive copy' : 'Discard draft'
  const signal = leased(AbortSignal.any([target.signal, lifetime.signal]))
  return sync.resolveDraft(action, () => ask({
    title: label + '?',
    message: overwrite
      ? 'This replaces the entire Drive Breakdown with your draft. Changes made elsewhere, including notes and Video links, will be lost. Keep both saves them side by side.'
      : unconfirmed() ? 'This removes it from this browser. It was sent to Google Drive without an answer. If it arrived, it stays there, and Refresh in your library shows it.'
        : absent.value ? 'It isn’t in Google Drive yet, so this removes everything you entered. This can’t be undone.'
          : 'This removes your unsaved edits from this browser. The Drive copy stays unchanged.',
    action: label, destructive: true,
  }, signal))
}

const keepDenied = computed(() => documentFile.value && breakdown.value
  && restriction({ file: documentFile.value, breakdown: breakdown.value }, 'drive'))
let keepAttempt: AbortController | undefined
const keepBoth = () => editing.claim(saveBoth)
async function saveBoth() {
  const target = workspace.value
  if (!target || wrongAccount.value || managing.value) return
  keepAttempt = new AbortController()
  const result = await sync.keepBoth(AbortSignal.any([keepAttempt.signal, lifetime.signal]))
  stopped.value = keepAttempt.signal.aborted ? failure.value : ''
  if (!result || target.signal.aborted) return
  if (result.file.parents?.includes(target.breakdowns.id)) target.added(result.file)
  else target.selected(result.file)
  const { id } = result.file
  tell('Both versions are saved. This is the one from Drive.', { signal: target.accountSignal, actions: [
    { label: 'Open “' + result.breakdown.title + '”', run: async () => !await router.push({ name: 'drive', params: { fileId: id } }) },
  ] })
}

const driveLink = computed(() => linked.value && driveUrl(linked.value))

async function authorize(kind: 'video' | 'document', browse = false) {
  const target = workspace.value
  const id = kind === 'video' ? linked.value?.id : props.fileId
  if (!target || !id || managing.value || !/^[\w-]+$/.test(id)) return
  managing.value = true
  sync.invalidateRead()
  const signal = AbortSignal.any([target.signal, lifetime.signal])
  try {
    const video = kind === 'document' ? link.value.video : undefined
    const picked = await target.pick(signal, browse ? undefined : [...new Set([id, ...(video ? [video.id] : [])])])
    if (!picked.length || signal.aborted) return
    approved.value = { account: target.account.permissionId, files: [...picked, ...approvedHere()] }
    const selected = picked.find(file => file.id === id)
    if (!selected) {
      throw new UserFacingError(!browse && video ? 'The Video is authorized. Now authorize the Breakdown to open it.'
        : 'Choose the linked file and retry.')
    }
    if (kind === 'document') await open(selected)
    else if (linked.value?.id === id) await loadVideo()
  } catch (cause) {
    if (!signal.aborted) {
      const message = explain(cause) ?? 'Picker failed. Retry later.'
      if (kind === 'document') fail(message)
      else mediaStatus.value = message
    }
  } finally {
    changed()
  }
}

type Management = NewVideo | 'picker'
/** What the page was `managing` is over. It can outlast the page, which keeps the lease until then. */
function changed() {
  managing.value = false
  if (lifetime.signal.aborted) editing.release()
}
/** A file takes long to upload, so that also goes on after a reload. */
async function uploading<T>(target: Workspace, id: string, from: Breakdown, file: File, run: Parameters<typeof carryOut<T, VideoWork>>[2]['run']): Promise<Ending<T>> {
  const ending = await carryOut(target, videoWork(target, { id, resourceKey: documentFile.value?.resourceKey }, from, file),
    { text: () => 'Uploading Video…', cancel: 'Cancel upload', file, until: lease.value?.signal, run })
  const say = (text: string) => tell(about(from.title || file.name, text), { tone: 'warning', signal: target.accountSignal })
  if (ending.state === 'busy') say('A Video is already being uploaded for this Breakdown. Wait for it, or cancel it first.')
  if (ending.state === 'stopped') say('The Video change was stopped. If its upload had finished, the Video is in your Videos folder.')
  return ending
}
/** The Video of a new Breakdown is an edit like any other, so the first save has it. */
async function changeNew(action: Management) {
  const target = workspace.value
  if (!target || !editable.value || saving.value || managing.value || wrongAccount.value) return
  const signal = leased(AbortSignal.any([target.signal, lifetime.signal]))
  managing.value = true
  choosing.value = false
  try {
    const choice = action === 'picker' ? (await target.pick(signal))[0] : action
    if (action === 'picker' && !choice) return
    let video: Breakdown['video']
    if (choice instanceof File) {
      const ending = await uploading(target, props.fileId, breakdown.value!, choice, (_, tools) => chosenVideo(target, choice, tools.signal, tools.report))
      if (ending.state === 'failed') throw ending.cause
      if (ending.state !== 'done') return
      // Without its page, the unsaved Breakdown can't take the Video.
      if (lifetime.signal.aborted) return tellVideoWaits(target, videoWork(target, { id: props.fileId }, breakdown.value!, choice))
      video = ending.value
    } else video = await during('Adding the Video…', report => chosenVideo(target, choice, signal, report), { signal: target.accountSignal })
    signal.throwIfAborted()
    release()
    breakdown.value!.video = video
    position = 0
    videoRevision.value++
    void loadVideo()
  } catch (cause) {
    if (!signal.aborted) fail(explain(cause) ?? 'Could not add the Video. Try again.')
    else if (!target.signal.aborted) tell('The Video was not added. ' + (explain(cause) ?? 'Try again.'), { tone: 'error', signal: target.accountSignal })
  } finally {
    changed()
  }
}
async function remove() {
  let file = documentFile.value
  const target = workspace.value
  if (!target || !file || !editable.value || managing.value || wrongAccount.value) return
  const signal = leased(AbortSignal.any([target.signal, lifetime.signal]))
  managing.value = true
  choosing.value = false
  const { workspace: through, sent } = trackWrites(target)
  try {
    // What is in the trash has to be complete, because restoring it brings back only that.
    await sync.settle(5000)
    if (signal.aborted) return
    if (dirty.value || saving.value) {
      throw new UserFacingError('It was not deleted, because Google Drive doesn’t have your latest edits yet. '
        + (conflict.value ? 'Decide which version to keep first.' : 'Save or discard them first.'))
    }
    // Trashing the file would leave them without a tile to open them from.
    if (!documentFile.value || editing.draftWaits()) return
    // As it is after that save.
    file = documentFile.value
    sync.invalidateRead()
    await deleteInDrive(through, file, signal, lease.value)
    documentFile.value = undefined
    breakdown.value = undefined
    release()
    if (!signal.aborted) await router.replace('/')
  } catch (cause) {
    // The page was left before anything was sent.
    if (signal.aborted && !sent()) return
    tell(about(itemName(file), (!signal.aborted && explain(cause)) || 'The deletion is not confirmed. Check Drive before retrying.'),
      { tone: 'error', signal: target.accountSignal })
  } finally {
    changed()
  }
}
const manage = (action: Management) => editing.claim(() => change(action))
async function change(action: Management) {
  const file = documentFile.value
  const target = workspace.value && leasedWorkspace(workspace.value, lease.value)
  if (absent.value) return changeNew(action)
  if (!target || !file || !editable.value || dirty.value || saving.value || managing.value || wrongAccount.value) return
  const page = leased(AbortSignal.any([target.signal, lifetime.signal]))
  const signal = leased(target.signal)
  sync.invalidateRead()
  const original: Breakdown = JSON.parse(JSON.stringify(breakdown.value))
  const old = original.video
  managing.value = true
  choosing.value = false
  const { workspace: through, sent } = trackWrites(target)
  let saved = false
  try {
    const choice = action === 'picker' ? (await target.pick(page))[0] : action
    if (action === 'picker' && !choice) return
    const label = choice ? 'Save Video' : 'Detach Video'
    const description = 'Save this change to “' + file.name + '”? Cuts and notes stay in place. Video access is unchanged.'
    if (!await ask({ title: label + '?', message: description, action: label }, page)) return
    let result
    if (choice instanceof File) {
      const ending = await uploading(target, file.id, original, choice, (_, tools) => changeVideo(through, file, original, choice, tools.signal, tools.report))
      if (ending.state === 'failed') throw ending.cause
      if (ending.state !== 'done') return
      result = ending.value
    } else result = await during('Updating Breakdown…', report => changeVideo(through, file, original, choice, signal, report), { signal: target.accountSignal })
    saved = true
    signal.throwIfAborted()
    target.documents.remember(result.file, result.breakdown)
    if (lifetime.signal.aborted) return void tell(about(itemName(file), 'Video change saved.'), { signal: target.accountSignal })
    release()
    position = 0
    videoRevision.value++
    sync.accept(result)
    void loadVideo()
    const problem = old?.kind === 'drive' && linked.value?.id !== old.id
      ? await during('Checking what else uses the previous Video…', () => offerUnusedVideo(target, old, signal), { signal: target.accountSignal }) : undefined
    tell(about(itemName(file), 'Video change saved.' + (problem ? ' ' + problem : '')), { tone: problem ? 'warning' : 'info', signal: target.accountSignal })
    if (linked.value && (old?.kind !== 'drive' || old.id !== linked.value.id)
      && documentFile.value?.shared && !signal.aborted) sharing.value = 'replacement'
  } catch (cause) {
    if (signal.aborted && (saved || !sent())) return
    tell(about(itemName(file), (!signal.aborted && explain(cause)) || 'The Video change is not confirmed. Check Drive before retrying.'),
      { tone: 'error', signal: target.accountSignal })
  } finally {
    changed()
  }
}
</script>

<template>
  <div class="drive-bar" :class="{ recovery }">
    <RouterLink to="/"><FontAwesomeIcon :icon="faArrowLeft" /> All Breakdowns</RouterLink>
    <h2 v-if="recovery">
      <FontAwesomeIcon :icon="workspace ? faLock : faCloud" /> Open Drive Breakdown
    </h2>
    <template v-if="!workspace || wrongAccount">
      <span role="status">{{ disconnected }}</span>
      <button v-if="connecting" @click="cancel">Cancel sign-in</button>
      <button v-else-if="wrongAccount" class="primary" @click="switchAccount"><FontAwesomeIcon :icon="faUserGroup" /> Switch account</button>
      <template v-else-if="lapsed">
        <span v-if="lapsed.email" class="muted">{{ lapsed.email }}</span>
        <button class="primary" @click="connect">Reconnect</button>
      </template>
      <button v-else class="primary" @click="connect"><FontAwesomeIcon :icon="faCloud" /> Google Drive</button>
    </template>
    <template v-else>
      <span v-if="!documentFile && news" role="status">{{ news }}</span>
      <button v-if="moved && documentFile && editable && !printing" title="Another tab is editing this Breakdown" @click="view.go('edit', position)">
        <FontAwesomeIcon :icon="faPen" /> Edit here
      </button>
      <template v-if="!documentFile && !opening && !managing">
        <button class="primary" @click="authorize('document')"><FontAwesomeIcon :icon="faKey" /> Authorize Breakdown{{ link.video ? ' and Video' : '' }}</button>
        <span v-if="link.video" class="hint">If Google shows both files, select both. On a computer, hold Ctrl or ⌘ for the second one.</span>
        <span class="hint">New shares can take time to appear. Try again later or check access in Drive.</span>
        <button class="quiet" @click="open()"><FontAwesomeIcon :icon="faRotateRight" /> Retry</button>
        <button class="quiet" @click="authorize('document', true)"><FontAwesomeIcon :icon="faFolderOpen" /> Browse Drive</button>
      </template>
      <SaveStatus v-if="(dirty && !absent && !saving) || unavailableDraft" state="unsaved">Unsaved edits{{ dirty && !durable ? ' in this tab only' : '' }}</SaveStatus>
      <!-- A question that stays until it is answered. Nothing here has to wait for it. -->
      <div v-if="conflict && documentFile" class="question panel" role="group" aria-labelledby="two-versions">
        <p id="two-versions">
          This Breakdown also changed in Drive. Both versions are safe: yours {{ durable ? 'in this browser' : 'in this tab' }}, the other in Drive.
        </p>
        <span v-if="keepDenied" class="hint">Keep both is unavailable. {{ keepDenied }}</span>
        <button v-if="keeping" @click="keepAttempt?.abort()">Cancel</button>
        <button v-else class="primary" :disabled="!!keepDenied || saving || deciding" @click="keepBoth">
          <FontAwesomeIcon :icon="faCopy" /> Keep both
        </button>
        <button v-if="editable" :disabled="saving || deciding" @click="resolveDraft('overwrite')">Replace Drive copy</button>
        <button :disabled="saving || deciding || opening" @click="resolveDraft('discard')">Discard draft</button>
      </div>
      <button v-else-if="dirty || unavailableDraft" :disabled="saving || deciding || opening" @click="resolveDraft('discard')">Discard draft</button>
      <button v-if="!saving && !opening && !managing && (status || failure || refreshError)" class="quiet" :disabled="connecting" @click="connect">Reconnect</button>
      <template v-if="documentFile">
        <span v-if="!editable" class="muted"><FontAwesomeIcon :icon="faEye" /> View only</span>
        <SaveStatus v-if="saving" state="saving">Saving…</SaveStatus>
        <SaveStatus v-else-if="absent" state="unsaved">{{ unconfirmed() ? 'Not confirmed in Drive' : 'Not in Drive yet' }}{{ dirty && !durable ? ', in this tab only' : '' }}</SaveStatus>
        <span v-else-if="refreshError && !dirty" class="muted">Not up to date</span>
        <SaveStatus v-else-if="editable && !dirty && !managing" state="saved">Synced</SaveStatus>
        <div class="doc-actions">
          <button v-if="dirty && !editable" @click="refresh">Retry access</button>
          <button v-if="editable && !conflict && (mode === 'edit' || dirty)" :class="{ primary: dirty }" :disabled="!dirty || saving || managing" @click="saveNow">
            <FontAwesomeIcon :icon="faFloppyDisk" /> {{ failure ? 'Retry save' : 'Save changes' }}
          </button>
          <button v-if="!printing" :disabled="dirty || saving || managing || !!absent" @click="sync.invalidateRead(); sharing = 'share'">
            <FontAwesomeIcon :icon="faShareNodes" /> Share
          </button>
          <button v-if="!printing" :disabled="dirty || saving || managing || !!absent" :title="dirty || absent ? 'Save changes first' : undefined"
            @click="startCopy">
            <FontAwesomeIcon :icon="faCopy" /> Save a copy
          </button>
        </div>
      </template>
    </template>
    <template v-if="!documentFile && (!workspace || !opening)">
      <span v-if="!workspace && !lapsed" class="hint">For signed-out viewing, try Drive directly. This app requires sign-in.</span>
      <a class="direct" :href="driveUrl(documentRef)" target="_blank" rel="noopener">
        Open Breakdown in Drive <FontAwesomeIcon :icon="faArrowUpRightFromSquare" />
      </a>
    </template>
  </div>
  <DriveShare v-if="sharing && workspace && documentFile && !wrongAccount" :workspace="workspace"
    :document="documentFile" :video="linked" :video-keys="videoKeys" :replacement="sharing === 'replacement'" @close="sharing = undefined; refresh()" />
  <SaveCopy v-if="copying && workspace && documentFile && breakdown && !wrongAccount" :workspace="workspace"
    :document="documentFile" :video-keys="videoKeys" :persist="persisted" @close="copying = false; refresh()" />
  <DriveVideoDialog v-if="choosing && workspace && editable && (!dirty || absent) && !wrongAccount"
    :workspace="workspace" :replacing="!!breakdown?.video" @cancel="choosing = false" @choose="manage" />
  <div :inert="managing || keeping || frozen" style="display: contents">
    <component :is="printing ? BreakdownPrintView : screens[mode]" :key="videoRevision"
      v-if="workspace && !wrongAccount && (documentFile || (opening && !dirty && !printing)) && breakdown">
      <template #actions="{ pause }">
        <!-- Not `disabled`: it stays focused through an autosave, and a tap on it explains the wait. -->
        <button class="drive-video" :aria-disabled="!!videoWaits" :aria-describedby="videoWaits ? 'video-waits' : undefined"
          :title="videoWaits || undefined" @click="chooseVideo(pause)">
          <FontAwesomeIcon fixed-width :icon="!videoWaits ? faFilm : saving ? faRotateRight : faFloppyDisk" :spin="saving" />
          {{ breakdown.video ? 'Change Video' : 'Add Video' }}
        </button>
        <span v-if="videoWaits" id="video-waits" hidden>{{ videoWaits }}</span>
      </template>
    </component>
  </div>
</template>

<style scoped>
.drive-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 24px; max-width: 1260px; margin: auto; font-size: 14px; }
.drive-bar > a:first-child { text-decoration: none; font-weight: 600; margin-right: auto; }
.drive-bar > a:first-child svg { margin-right: 5px; }
.question { flex-basis: 100%; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 12px 14px; }
.question p { flex-basis: 100%; margin: 0; }
.doc-actions { display: flex; flex-wrap: wrap; align-items: center; gap: inherit; }
.recovery { justify-content: center; text-align: center; gap: 8px; text-wrap: balance; }
.recovery > a:first-child { flex-basis: 100%; text-align: left; }
.recovery h2 { flex-basis: 100%; margin: 8vh 0 0; font-size: 22px; }
.recovery h2 svg { display: block; margin: 0 auto 16px; color: var(--accent); font-size: 30px; }
.recovery .primary { margin: 12px auto; min-height: 44px; }
.recovery span, .recovery .direct { flex-basis: 100%; }
/* The back link stays where it is on every page. The rest is a narrow column. */
.recovery .hint, .recovery .message:not(.busy) { margin-inline: max(0px, 50% - 250px); }
.hint { color: var(--muted); }
.direct { display: inline-flex; justify-content: center; align-items: center; gap: 5px; }
.direct svg { font-size: 11px; }
.drive-bar span:empty { display: none; }
.drive-video[aria-disabled='true'] { color: var(--muted); border-style: dashed; cursor: default; }
.drive-video[aria-disabled='true']:hover { border-color: var(--line); }
@media print {
  .drive-bar { display: none; }
}
@media (max-width: 600px) {
  .drive-bar { padding: 8px 14px; font-size: 13px; gap: 8px; }
  /* Words are enough here, and the buttons fit on one line. */
  .doc-actions { gap: 6px; }
  .doc-actions > button { padding-inline: 9px; }
  .doc-actions > button svg { display: none; }
}
</style>
