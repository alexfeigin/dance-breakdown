<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, shallowRef, watch } from 'vue'
import { useRouter, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ask, tell } from '../composables/confirmation'
import { driveSession } from '../composables/drive'
import { driveViewKey, type DriveView, type Mode } from '../composables/driveView'
import { AccessLost } from '../lib/driveResponse'
import { openDocument } from '../lib/driveDocuments'
import { createNotice } from '../composables/createNotice'
import { finishDocument, newDocument, type Created } from '../lib/driveCreate'
import { MissingFile } from '../lib/fileTransfers'
import { restriction } from '../lib/driveCopy'
import { checkVideo, downloadVideo, recordingChanged, type PlayingVideo } from '../lib/driveVideo'
import { useDriveEditing } from '../composables/driveEditing'
import { useDriveSync } from '../composables/driveSync'
import { hasDraft, peekDraft } from '../lib/driveDraft'
import { leasedWorkspace, leasesSupported } from '../lib/editLease'
import { flash } from '../composables/flash'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faArrowLeft, faArrowUpRightFromSquare, faCheck, faCloud, faCopy, faEye, faFloppyDisk,
  faFolderOpen, faKey, faLock, faPen, faRotateRight, faShareNodes, faUserGroup,
} from '@fortawesome/free-solid-svg-icons'
import AppMessage from '../components/AppMessage.vue'
import SaveCopy from '../components/SaveCopy.vue'
import DriveShare from '../components/DriveShare.vue'
import { driveUrl, linkedFiles } from '../lib/driveSharing'
import DriveVideoDialog from '../components/DriveVideoDialog.vue'
import { changeVideo, checkPath, chosenVideo, videoReference, type VideoKeys } from '../lib/driveLibrary'
import { deleteInDrive, offerUnusedVideo } from '../composables/deleting'
import type { Breakdown, DriveReference, YouTubeVideo } from '../lib/types'
import { VideoTooLarge } from '../lib/videoSize'
import { parseYouTube } from '../lib/youtube'
import { UserFacingError } from '../lib/userFacingError'
import BreakdownWatchView from './BreakdownWatchView.vue'
import BreakdownEditorView from './BreakdownEditorView.vue'
import BreakdownCutView from './BreakdownCutView.vue'
import BreakdownPrintView from './BreakdownPrintView.vue'

const router = useRouter()
const props = defineProps<{ fileId: string; screen?: string }>()
/** The handout, on its own URL so a reload returns to it. The mode underneath stays for the way back. */
const printing = computed(() => props.screen === 'print')
const { workspace, lapsed, prepare, connect, switchAccount, connecting, error, info, cancel } = driveSession
prepare()
const screens = { view: BreakdownWatchView, edit: BreakdownEditorView, cut: BreakdownCutView }
const mode = ref<Mode>('view')
const video = shallowRef<{ url: string; name: string; identity: PlayingVideo }>()
const mediaStatus = ref('')
const mediaFailed = ref<'access' | 'playback' | 'size'>()
const status = ref('')
/** Whether `status` says that something didn't work. */
const failed = ref(false)
watch(status, () => { failed.value = false }, { flush: 'sync' })
function fail(message: string) {
  status.value = message
  failed.value = true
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
const linked = computed(() => plan.value && videoReference(plan.value, videoKeys.value))
const videoRevision = ref(0)
const opening = ref(false)
const managing = ref(false)
const resolving = ref(false)
const cuts = (item: Breakdown) => JSON.stringify(item.patterns.map(segment => [segment.id, segment.timestamp]))
const sync = useDriveSync((before, after) => {
  const videoChanged = JSON.stringify(before.video) !== JSON.stringify(after.video)
  // The Cut session's cursor and undo stack refer to specific Segment indices.
  if (mode.value === 'cut' && (videoChanged || cuts(before) !== cuts(after))) mode.value = 'edit'
  if (videoChanged) {
    release()
    position = 0
    videoRevision.value++
    void loadVideo()
  }
}, leasesSupported())
const { absent, conflict, deciding, keeping, unavailableDraft } = sync
const { plan, file: documentFile, editable, dirty, owner, durable, saving, save, failure, warning, refreshError } = sync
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
  if (exposed) {
    createNotice.value = { account, fileId: file.id,
      text: 'The folder of “' + file.name + '” is shared, so other people may see this Breakdown. You can move or delete it in your library.' }
  }
  // While leaving, this would cancel the way out.
  if (!leaving) void dropQuery('new')
}
const exposed = computed(() => createNotice.value?.fileId === props.fileId
  && createNotice.value.account === workspace.value?.account.permissionId ? createNotice.value.text : '')
watch(editable, allowed => {
  if (!allowed) {
    choosing.value = false
    mode.value = 'view'
  }
})
/** Someone else's unsaved edits are on this page: another account is connected, or was last. */
const wrongAccount = computed(() => dirty.value && owner.value !== (workspace.value?.account.permissionId ?? lapsed.value?.account))
/** After a reload, edits that wait in this browser for the account to reconnect. */
const storedDraft = computed(() => {
  if (workspace.value || !lapsed.value) return false
  try {
    return !!peekDraft(lapsed.value.account, props.fileId).plan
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
/** What the bar says about the Breakdown itself. Progress and problems share `status`. */
const news = computed(() => failure.value || refreshError.value || status.value)
const newsTone = computed(() => failure.value ? failure.value === stopped.value ? 'info' : 'error' : refreshError.value ? 'warning'
  : failed.value ? 'error' : opening.value || managing.value ? 'busy' : 'warning')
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
    mode.value = 'view'
    if (!documentFile.value && workspace.value && !opening.value) void open()
  },
})
const { lease, moved, waiting, frozen, notice } = editing
/** For work that needs the lease. Ends when another tab takes it over. */
const leased = (signal: AbortSignal) => lease.value ? AbortSignal.any([signal, lease.value.signal]) : signal

function edit(next: Mode, time?: number | null) {
  if (!editable.value) return
  void editing.claim(() => {
    if (!editable.value) return
    position = time ?? 0
    kept.value = undefined
    choosing.value = false
    mode.value = next
  })
}

const view: DriveView = {
  get plan() { return plan.value! },
  get editable() { return editable.value },
  get canDelete() { return !!documentFile.value?.capabilities?.canTrash },
  get needsSave() { return dirty.value || saving.value || !!absent.value },
  get isNew() { return !!absent.value },
  editingTitle(typing) { (typing ? sync.pause : sync.resume)() },
  get saving() { return saving.value },
  chooseVideo() { choosing.value = true },
  print() {
    const { query } = router.currentRoute.value
    void router.push({ name: 'drive', params: { fileId: props.fileId, screen: 'print' }, query })
  },
  duplicate() { startCopy() },
  startInTitle() {
    const start = titleRequested
    titleRequested = false
    return start
  },
  deleteDocument() { void editing.claim(remove) },
  get position() { return position },
  video,
  navigate(next, time) {
    if (next !== 'view') return edit(next, time)
    position = time ?? 0
    kept.value = undefined
    choosing.value = false
    mode.value = next
  },
}
provide(driveViewKey, view)
function startCopy() {
  sync.invalidateRead()
  copying.value = true
}

/** A tile, and **Open** in its menu, ask for the editor, once. A reload or a copied address opens View mode. */
let editRequested = !!router.currentRoute.value.query.edit
/** A new Breakdown also starts in its title. */
let titleRequested = false
async function dropQuery(...names: string[]) {
  const query = { ...router.currentRoute.value.query }
  for (const name of names) delete query[name]
  await router.replace({ query })
}
async function startEditing() {
  if (!editRequested) {
    if (router.currentRoute.value.query.new) await dropQuery('new')
    return
  }
  editRequested = false
  await dropQuery('edit', 'new')
  if (documentFile.value) view.navigate('edit')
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
const poll = setInterval(refresh, 3000)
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
  mediaStatus.value = 'Preparing video…'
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
  mediaStatus.value = cause instanceof UserFacingError ? cause.message : 'Video unavailable. Check your connection.'
  mediaFailed.value = cause instanceof AccessLost ? 'access' : 'playback'
}

function playbackError(event: Event) {
  const player = event.target
  if (!(player instanceof HTMLVideoElement) || player.currentSrc !== video.value?.url) return
  release()
  mediaStatus.value = 'Playback failed. Retry video or try another format in Drive.'
  mediaFailed.value = 'playback'
}

/** The draft after **Keep both** saved it as its own document. */
const kept = ref<{ id: string; title: string }>()
// A reconnect or retry reads the Breakdown again, but the user opened it once.
const viewedBy = new Set<string>()
/** Accounts that had this Breakdown in their library before Drive stopped finding it. */
const lostBy = new Set<string>()
/** A Breakdown that Drive has no file for yet. The first save with input creates it, from this page. */
async function openNew(target: NonNullable<typeof workspace.value>, { doc, file, plan: initial }: NonNullable<ReturnType<typeof newDocument>>, signal: AbortSignal) {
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
    sync.start(target, signal, { file, plan: initial }, got, {
      doc, created,
      confirmShared: folder => ask({
        title: 'Create in a shared folder?', action: 'Create',
        message: 'People with access to “' + folder.name + '” will be able to see this Breakdown.',
      }, signal),
    })
    titleRequested = editRequested && !dirty.value
    editRequested = false
    await dropQuery('edit')
    view.navigate('edit')
    void loadVideo()
  } catch (cause) {
    if (!signal.aborted) fail(cause instanceof UserFacingError ? cause.message : 'Could not open this Breakdown. Retry.')
  } finally {
    if (!signal.aborted) opening.value = false
  }
}
async function open(selection?: DriveReference) {
  copying.value = false
  sharing.value = undefined
  choosing.value = false
  kept.value = undefined
  release()
  sync.stop()
  editing.cancel()
  if (!dirty.value) editing.release()
  position = 0
  const target = workspace.value
  opening.value = false
  if (!target || wrongAccount.value) return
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
  if (showCached) plan.value = structuredClone(cached)
  status.value = showCached ? 'Checking for updates…' : 'Opening Breakdown…'
  if (showCached && cached.video?.kind === 'drive') status.value += ' Preparing video…'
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
    void startEditing()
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
      : cause instanceof UserFacingError ? cause.message : 'Could not open this Breakdown. Check your connection and retry.')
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
      ? 'This replaces the entire Drive Breakdown with your draft. Changes made elsewhere, including notes and video links, will be lost. Keep both saves them side by side.'
      : unconfirmed() ? 'This removes it from this browser. It was sent to Google Drive without an answer. If it arrived, it stays there, and Refresh in your library shows it.'
        : absent.value ? 'It isn’t in Google Drive yet, so this removes everything you entered. This can’t be undone.'
          : 'This removes your unsaved edits from this browser. The Drive copy stays unchanged.',
    action: label, destructive: true,
  }, signal))
}

const keepDenied = computed(() => documentFile.value && plan.value
  && restriction({ file: documentFile.value, plan: plan.value }, 'drive'))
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
  kept.value = { id: result.file.id, title: result.plan.title }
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
      throw new UserFacingError(!browse && video ? 'The video is authorized. Now authorize the Breakdown to open it.'
        : 'Choose the linked file and retry.')
    }
    if (kind === 'document') await open(selected)
    else if (linked.value?.id === id) await loadVideo()
  } catch (cause) {
    if (!signal.aborted) {
      const message = cause instanceof UserFacingError ? cause.message : 'Picker failed. Retry later.'
      if (kind === 'document') fail(message)
      else mediaStatus.value = message
    }
  } finally {
    managing.value = false
  }
}

type Management = DriveReference | File | YouTubeVideo | 'picker' | null
/** The Video of a new Breakdown is an edit like any other, so the first save has it. */
async function changeNew(action: Management) {
  const target = workspace.value
  if (!target || !editable.value || saving.value || managing.value || wrongAccount.value) return
  const signal = leased(AbortSignal.any([target.signal, lifetime.signal]))
  managing.value = true
  choosing.value = false
  status.value = ''
  try {
    if (action === 'picker') {
      const [choice] = await target.pick(signal)
      if (!choice) return
      action = choice
    }
    const video = await chosenVideo(target, action, signal, text => {
      if (!signal.aborted) status.value = text
    })
    signal.throwIfAborted()
    release()
    plan.value!.video = video
    position = video?.kind === 'youtube' ? parseYouTube(video.url)?.start ?? 0 : 0
    videoRevision.value++
    status.value = ''
    void loadVideo()
  } catch (cause) {
    if (!signal.aborted) fail(cause instanceof UserFacingError ? cause.message : 'Could not add the video. Try again.')
  } finally {
    managing.value = false
    if (signal.aborted) status.value = ''
  }
}
async function remove() {
  const file = documentFile.value
  const target = workspace.value
  if (!target || !file || !editable.value || dirty.value || saving.value || managing.value || wrongAccount.value) return
  const signal = leased(AbortSignal.any([target.signal, lifetime.signal]))
  // Trashing the file would leave them without a tile to open them from.
  if (editing.draftWaits()) return
  sync.invalidateRead()
  managing.value = true
  choosing.value = false
  status.value = ''
  try {
    await deleteInDrive(target, file, signal, lease.value)
    documentFile.value = undefined
    plan.value = undefined
    release()
    if (!signal.aborted) await router.replace('/')
  } catch (cause) {
    if (!signal.aborted) fail(cause instanceof UserFacingError ? cause.message : 'Change unconfirmed. Check Drive before retrying.')
  } finally {
    managing.value = false
  }
}
const manage = (action: Management) => editing.claim(() => change(action))
async function change(action: Management) {
  const file = documentFile.value
  const target = workspace.value && leasedWorkspace(workspace.value, lease.value)
  if (absent.value) return changeNew(action)
  if (!target || !file || !editable.value || dirty.value || saving.value || managing.value || wrongAccount.value) return
  const signal = leased(AbortSignal.any([target.signal, lifetime.signal]))
  sync.invalidateRead()
  const original: Breakdown = JSON.parse(JSON.stringify(plan.value))
  const old = original.video
  managing.value = true
  choosing.value = false
  status.value = ''
  try {
    if (action === 'picker') {
      const [choice] = await target.pick(signal)
      if (!choice) return
      action = choice
    }
    const label = action ? 'Save video' : 'Detach video'
    const description = 'Save this change to “' + file.name + '”? Cuts and notes stay in place. Video access is unchanged.'
    if (!await ask({ title: label + '?', message: description, action: label }, signal)) return
    status.value = 'Updating Breakdown…'
    const result = await changeVideo(target, file, original, action, signal, text => {
      if (!signal.aborted) status.value = text
    })
    signal.throwIfAborted()
    target.documents.remember(result.file, result.plan)
    release()
    position = result.plan.video?.kind === 'youtube' ? parseYouTube(result.plan.video.url)?.start ?? 0 : 0
    videoRevision.value++
    sync.accept(result)
    void loadVideo()
    const completed = 'Video change saved.'
    status.value = completed
    if (old?.kind === 'drive' && linked.value?.id !== old.id) {
      status.value = completed + ' Checking other references…'
      const problem = await offerUnusedVideo(target, old, signal)
      status.value = completed + (problem ? ' ' + problem : '')
    }
    if (linked.value && (old?.kind !== 'drive' || old.id !== linked.value.id)
      && documentFile.value?.shared && !signal.aborted) sharing.value = 'replacement'
    if (status.value === completed) {
      status.value = ''
      flash(completed)
    }
  } catch (cause) {
    if (signal.aborted) return
    if (cause instanceof VideoTooLarge) {
      status.value = ''
      void tell('Couldn’t add the video', cause.message)
      return
    }
    fail(cause instanceof UserFacingError ? cause.message : 'Change unconfirmed. Check Drive before retrying.')
  } finally {
    managing.value = false
    if (signal.aborted) status.value = ''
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
      <AppMessage v-if="error || info" :tone="error ? 'error' : 'info'" role="status">{{ error || info }}</AppMessage>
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
      <!-- On its own page, right under the heading, it needs no box. -->
      <span v-if="recovery" role="status">{{ news }}</span>
      <AppMessage v-else-if="news" :tone="newsTone" role="status">{{ news }}</AppMessage>
      <AppMessage v-if="warning" tone="warning">{{ warning }}</AppMessage>
      <AppMessage v-if="notice" tone="warning">{{ notice }}</AppMessage>
      <AppMessage v-if="exposed" tone="warning">{{ exposed }}</AppMessage>
      <template v-if="waiting">
        <AppMessage tone="busy">Starting to edit…</AppMessage>
        <button class="quiet" @click="editing.cancel()">Cancel</button>
      </template>
      <template v-else-if="moved && documentFile">
        <AppMessage>Editing moved to another tab.</AppMessage>
        <button v-if="editable && !printing" @click="edit('edit', position)"><FontAwesomeIcon :icon="faPen" /> Edit here</button>
      </template>
      <template v-if="!documentFile && !opening && !managing">
        <button class="primary" @click="authorize('document')"><FontAwesomeIcon :icon="faKey" /> Authorize Breakdown{{ link.video ? ' and video' : '' }}</button>
        <span v-if="link.video" class="hint">If Google shows both files, select both. On a computer, hold Ctrl or ⌘ for the second one.</span>
        <span class="hint">New shares can take time to appear. Try again later or check access in Drive.</span>
        <button class="quiet" @click="open()"><FontAwesomeIcon :icon="faRotateRight" /> Retry</button>
        <button class="quiet" @click="authorize('document', true)"><FontAwesomeIcon :icon="faFolderOpen" /> Browse Drive</button>
      </template>
      <AppMessage v-if="error" tone="error">{{ error }}</AppMessage>
      <AppMessage v-else-if="info">{{ info }}</AppMessage>
      <strong v-if="(dirty && !absent) || unavailableDraft">Unsaved edits</strong>
      <AppMessage v-if="conflict && documentFile && !keeping" tone="warning">
        This Breakdown also changed in Drive. Both versions are safe: yours {{ durable ? 'in this browser' : 'in this tab' }}, the other in Drive.
      </AppMessage>
      <template v-if="conflict && documentFile">
        <button v-if="keeping" @click="keepAttempt?.abort()">Cancel</button>
        <button v-else class="primary" :disabled="!!keepDenied || saving || deciding" @click="keepBoth">
          <FontAwesomeIcon :icon="faCopy" /> Keep both
        </button>
        <span v-if="keepDenied" class="hint">Keep both is unavailable. {{ keepDenied }}</span>
      </template>
      <AppMessage v-if="kept">
        Both versions are saved. This is the one from Drive.
        <RouterLink :to="{ name: 'drive', params: { fileId: kept.id } }">Open “{{ kept.title }}”</RouterLink>
      </AppMessage>
      <button v-if="dirty || unavailableDraft" :disabled="saving || deciding || opening" @click="resolveDraft('discard')">Discard draft</button>
      <button v-if="!saving && !opening && !managing && (status || failure || refreshError)" class="quiet" :disabled="connecting" @click="connect">Reconnect</button>
      <template v-if="documentFile">
        <span v-if="!editable" class="muted"><FontAwesomeIcon :icon="faEye" /> View only</span>
        <span v-if="saving" role="status">Saving…</span>
        <span v-else-if="absent" role="status" class="muted">{{ unconfirmed() ? 'Not confirmed in Drive' : 'Not in Drive yet' }}</span>
        <span v-else-if="editable && !dirty && !refreshError && !managing" role="status" class="synced"><FontAwesomeIcon :icon="faCheck" /> Synced</span>
        <div class="doc-actions">
          <button v-if="dirty && !editable" @click="refresh">Retry access</button>
          <button v-if="editable && conflict" :disabled="saving || deciding" @click="resolveDraft('overwrite')">Replace Drive copy</button>
          <button v-else-if="editable && (mode === 'edit' || dirty)" :class="{ primary: dirty }" :disabled="!dirty || saving || managing" @click="editing.claim(save)">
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
        <div v-if="mediaStatus && !printing" class="recording" :class="{ unavailable: mediaFailed }">
          <AppMessage :tone="mediaFailed ? 'warning' : 'busy'" role="status">{{ mediaStatus }}</AppMessage>
          <a v-if="linked && mediaFailed !== 'access'" :href="driveLink" target="_blank" rel="noopener">Open video in Drive</a>
          <template v-if="linked && mediaFailed && mediaFailed !== 'size'">
            <a v-if="mediaFailed === 'access'" class="btn primary" :href="driveLink" target="_blank" rel="noopener">
              Request access <FontAwesomeIcon :icon="faArrowUpRightFromSquare" />
            </a>
            <button class="quiet" :disabled="managing" @click="loadVideo()"><FontAwesomeIcon :icon="faRotateRight" /> Retry video</button>
            <button v-if="mediaFailed === 'playback'" class="quiet" :disabled="managing" @click="loadVideo(false)">Retry without caching</button>
            <template v-if="mediaFailed === 'access'">
              <button class="quiet" :disabled="managing" @click="authorize('video')"><FontAwesomeIcon :icon="faKey" /> Authorize video</button>
              <button class="quiet" :disabled="managing" @click="authorize('video', true)"><FontAwesomeIcon :icon="faFolderOpen" /> Browse Drive</button>
            </template>
          </template>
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
  <SaveCopy v-if="copying && workspace && documentFile && plan && !wrongAccount" :workspace="workspace"
    :document="documentFile" :video-keys="videoKeys" :persist="persisted" @close="copying = false; refresh()" />
  <DriveVideoDialog v-if="choosing && workspace && editable && (!dirty || absent) && !wrongAccount"
    :workspace="workspace" :replacing="!!plan?.video" @cancel="choosing = false" @choose="manage" />
  <div :inert="managing || keeping || frozen" style="display: contents" @error.capture="playbackError">
    <component :is="printing ? BreakdownPrintView : screens[mode]" :key="videoRevision"
      v-if="workspace && !wrongAccount && (documentFile || (opening && !dirty && !printing)) && plan" :id="fileId" />
  </div>
</template>

<style scoped>
.drive-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 24px; max-width: 1260px; margin: auto; font-size: 14px; }
.drive-bar > a:first-child { text-decoration: none; font-weight: 600; margin-right: auto; }
.drive-bar > a:first-child svg { margin-right: 5px; }
.synced { color: var(--accent); font-size: 13px; }
.message { margin: 0; }
/* A box gets its own line. Progress stays in the row, because it soon goes. */
.message:not(.busy) { flex-basis: 100%; }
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
.recording { display: flex; gap: 4px 10px; align-items: center; flex-wrap: wrap; }
.unavailable { width: 100%; }
.drive-bar span:empty { display: none; }
@media print {
  .drive-bar { display: none; }
}
@media (max-width: 600px) {
  .drive-bar { padding: 8px 14px; font-size: 13px; gap: 8px; }
  .unavailable { gap: 8px 4px; }
  .unavailable .quiet { padding-inline: 6px; }
  /* Words are enough here, and the buttons fit on one line. */
  .doc-actions { gap: 6px; }
  .doc-actions > button { padding-inline: 9px; }
  .doc-actions > button svg { display: none; }
}
</style>
