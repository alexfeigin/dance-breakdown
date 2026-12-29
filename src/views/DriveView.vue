<script setup lang="ts">
import { computed, onBeforeUnmount, provide, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ask } from '../composables/confirmation'
import { tell } from '../composables/messages'
import { driveSession } from '../composables/driveSession'
import { openBreakdownKey, type OpenBreakdown, type VideoWay } from '../composables/openBreakdown'
import { MissingFile } from '../lib/drive/driveErrors'
import { openDocument } from '../lib/drive/driveDocuments'
import { finishDocument, newDocument } from '../lib/drive/driveCreate'
import { driveEdits } from '../composables/driveEdits'
import { confirmShared, duplicateInDrive } from '../composables/createInDrive'
import { hasDraft } from '../lib/drive/driveDraft'
import { trackWrites } from '../lib/drive/editLease'
import { faArrowUpRightFromSquare, faFolderOpen, faKey, faRotateRight } from '@fortawesome/free-solid-svg-icons'
import DriveBar from '../components/DriveBar.vue'
import SaveStatus from '../components/SaveStatus.vue'
import TwoVersions from '../components/TwoVersions.vue'
import SaveCopy from '../components/SaveCopy.vue'
import DriveShare from '../components/DriveShare.vue'
import { driveUrl, linkedFiles } from '../lib/drive/driveSharing'
import DriveVideoDialog from '../components/DriveVideoDialog.vue'
import { checkPath, itemName, type VideoKeys, videoReference } from '../lib/drive/driveLibrary'
import { deleteInDrive } from '../composables/deleting'
import { timings } from '../lib/timings'
import type { Breakdown, DriveReference } from '../lib/breakdown/types'
import { about } from '../lib/wording'
import { explain, UserFacingError } from '../lib/userFacingError'
import BreakdownWatchView from './BreakdownWatchView.vue'
import BreakdownEditorView from './BreakdownEditorView.vue'
import BreakdownCutView from './BreakdownCutView.vue'
import BreakdownPrintView from './BreakdownPrintView.vue'
import { clone } from '../lib/clone'
import { useLifetime } from '../composables/lifetime'
import { useEventListener } from '@vueuse/core'
import { untilAny } from '../lib/signals'
import { useDrivePlayback } from '../composables/drivePlayback'
import { useDriveScreens } from '../composables/driveScreens'
import { useDriveVideoChange } from '../composables/driveVideoChange'
import type { DriveFile } from '../lib/drive/drive'

const props = defineProps<{ fileId: string; screen?: string }>()
const router = useRouter()
const { workspace, lapsed, prepare } = driveSession
prepare()
const screens = { view: BreakdownWatchView, edit: BreakdownEditorView, cut: BreakdownCutView }
const lifetime = useLifetime()
// They outlast this page until Drive has them.
const edits = driveEdits(props.fileId)
const { sync, editing } = edits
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
const choosing = ref(false)
const sharing = ref<'share' | 'replacement'>()
const copying = ref(false)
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
const { absent, conflict, theirs, leftBehind, deciding, unavailableDraft } = sync
const { breakdown, file: documentFile, editable, dirty, owner, durable, saving, save, failure, refreshError } = sync
const { printing, mode, address, follow, fallBack, go } = useDriveScreens({
  fileId: props.fileId, screen: () => props.screen, edits, lifetime, moving() { choosing.value = false },
})
const playback = useDrivePlayback({
  workspace, linked, lifetime,
  // A handout needs no recording. It loads on the way back.
  allowed: () => !wrongAccount.value && !printing.value,
})
/** Where the Video starts on the next screen. */
let position = 0
/** The Breakdown on screen has another Video now. */
function replaced() {
  playback.release()
  position = 0
  videoRevision.value++
  void playback.load()
}
/** Another version came on screen. */
function changed(before: Breakdown, after: Breakdown) {
  const videoChanged = JSON.stringify(before.video) !== JSON.stringify(after.video)
  // The Cut session's cursor and undo stack refer to specific Segment indices.
  if (mode.value === 'cut' && (videoChanged || cuts(before) !== cuts(after))) void fallBack('edit')
  if (videoChanged) replaced()
}
watch(documentFile, file => {
  if (!file) {
    sharing.value = undefined
    copying.value = false
    playback.release()
  }
})
watch(editable, allowed => {
  if (!allowed) {
    choosing.value = false
    void fallBack('view')
  }
})
/** Someone else's unsaved edits are on this page: another account is connected, or was last. */
const wrongAccount = computed(() => dirty.value && owner.value !== (workspace.value?.account.permissionId ?? lapsed.value?.account))
/** The Breakdown on this page belongs to the account that this tab is waiting for. It stays, and can be edited. */
const waiting = computed(() => !workspace.value && !!documentFile.value && !!lapsed.value && lapsed.value.account === owner.value)
edits.show({
  changed,
  busy: () => managing.value,
  idle: () => mode.value === 'view' && !opening.value && !resolving.value,
  stopped() {
    choosing.value = false
    void fallBack('view')
    if (!documentFile.value && workspace.value && !opening.value) void open()
  },
  created({ file }) {
    viewedBy.add(owner.value)
    if (file.id === props.fileId) void dropNew()
  },
})
const { lease, frozen, notice } = editing
/** The user asks for a save, so a failure is news again, also if it is the same one. */
function saveNow() {
  edits.problemAgain()
  void editing.claim(save)
}
/** For work that needs the lease. Ends when another tab takes it over. */
const leased = (signal: AbortSignal) => untilAny(signal, lease.value?.signal)

const needsSave = computed(() => dirty.value || saving.value || !!absent.value)
/** Why the Video can't be changed yet. Its button shows this, and says it when it is used anyway. */
const videoWaits = computed(() => {
  if (!workspace.value) return 'Reconnect Google Drive first.'
  // A new one gets its Video with the first save.
  if (!needsSave.value || (absent.value && !saving.value)) return ''
  return saving.value ? 'Saving. Try again in a moment.' : 'Save your edits first.'
})
/** What the page says about the Breakdown on it, beside the title or, on a screen without that, in the bar. */
const saveState = computed((): { state: 'saved' | 'saving' | 'unsaved' | 'stale'; text: string } | undefined => {
  /** True for as long as Drive doesn't have them, also while the app tries again. */
  const only = durable.value ? 'Only on this device' : 'Only in this tab'
  if (documentFile.value && saving.value && !failure.value) return { state: 'saving', text: 'Saving…' }
  if (documentFile.value && absent.value) {
    return { state: 'unsaved', text: unconfirmed() ? 'Not confirmed in Drive' : dirty.value ? only : 'Not in Drive yet' }
  }
  if (dirty.value) return { state: 'unsaved', text: only }
  if (leftBehind.value || unavailableDraft.value) return { state: 'unsaved', text: 'Unsaved work on this device' }
  if (!documentFile.value) return
  if (refreshError.value) return { state: 'stale', text: 'Not up to date' }
  if (editable.value && !managing.value) return { state: 'saved', text: 'Synced' }
  return undefined
})
/** What the user can do about a Video that isn't playing. */
function videoWays(): VideoWay[] {
  const href = driveLink.value
  const failed = playback.failed.value
  const retry = (persist?: boolean) => { if (!managing.value) void playback.load(persist) }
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
const shown = computed(() => !!breakdown.value && !wrongAccount.value
  && (waiting.value || (!!workspace.value && !!(documentFile.value || (opening.value && !dirty.value && !printing.value)))))
provide(openBreakdownKey, {
  get accountSignal() { return accountSignal },
  get breakdown() { return breakdown.value! },
  get editable() { return editable.value && !conflict.value },
  get canDelete() { return !!documentFile.value?.capabilities?.canTrash },
  get unavailable() {
    if (!workspace.value) return { duplicate: 'Reconnect Google Drive first', delete: 'Reconnect Google Drive first.' }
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
    go(next)
  },
  video: {
    get waits() { return videoWaits.value || undefined },
    choose() { choosing.value = true },
    get source() { return playback.video.value && { url: playback.video.value.url, name: playback.video.value.name, note: 'Playing from Drive' } },
    get problem() { return playback.status.value ? { text: playback.status.value, ways: videoWays() } : undefined },
    failed: playback.unplayable,
  },
} satisfies OpenBreakdown)
const duplicating = ref(false)
async function duplicate() {
  const target = workspace.value
  const file = documentFile.value
  if (!target || !file || !breakdown.value || wrongAccount.value || duplicating.value) return
  // Its folder and Video belong to someone else, so the user chooses what to do about them.
  if (!file.ownedByMe) return startCopy()
  duplicating.value = true
  try {
    const id = await duplicateInDrive(target, file, lifetime, clone(breakdown.value), absent.value?.doc)
    if (id && !lifetime.aborted && !target.signal.aborted) await router.push({ name: 'drive', params: { fileId: id, screen: 'edit' } })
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

/** A new Breakdown was sent, and Drive's answer didn't arrive. It may be there. */
const unconfirmed = () => !!absent.value?.doc.hashes.length
function refresh() {
  if (!document.hidden && !managing.value && !sharing.value && !copying.value && !choosing.value) void sync.refresh()
}
function resume() {
  if (document.hidden) return playback.cancelCheck()
  refresh()
  void playback.check()
}
function reconnect() {
  if (!workspace.value || wrongAccount.value || opening.value || managing.value || deciding.value) return
  if (!documentFile.value) void open()
  else sync.reconnect()
}
const poll = setInterval(refresh, timings.checkDrive)
useEventListener(document, 'visibilitychange', resume)
useEventListener(window, 'online', reconnect)
onBeforeUnmount(() => {
  clearInterval(poll)
  playback.release()
  edits.leave()
})

watch(printing, now => {
  if (!now && !playback.video.value && !playback.status.value && documentFile.value) void playback.load()
})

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
    // Not the page's lifetime: a save goes on without it.
    sync.start(target, target.signal, { file, breakdown: initial }, got, {
      doc, created: edits.created,
      // It can be asked after this page is left too.
      confirmShared: confirmShared(target.signal),
    })
    titleRequested = !!router.currentRoute.value.query.new && !dirty.value
    void follow()
    void playback.load()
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
  playback.release()
  sync.stop()
  editing.cancel()
  if (!dirty.value) editing.release()
  position = 0
  const target = workspace.value
  opening.value = false
  if (!target || wrongAccount.value) return
  accountSignal = target.accountSignal
  edits.belongsTo(target)
  const signal = untilAny(target.signal, lifetime)
  const begun = newDocument(target.account.permissionId, props.fileId)
  if (begun) return openNew(target, begun, signal)
  opening.value = true
  // Someone else's notes wait for Drive to confirm access, whether or not the shared list names them.
  const requireLive = !!selection || !!documentRef.value.resourceKey || target.shared.value.some(item => item.id === props.fileId)
    || target.documents.borrowed(props.fileId)
    || ['recent', 'shared'].includes(String(router.currentRoute.value.query.from))
  const cached = !requireLive && target.documents.preview(props.fileId)
  const showCached = cached && !dirty.value
  if (showCached) breakdown.value = clone(cached)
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
    sync.start(target, target.signal, result, lease.value)
    target.opened(result.file)
    lostBy.delete(account)
    if (!viewedBy.has(account)) {
      viewedBy.add(account)
      target.viewed(result.file)
    }
    status.value = ''
    void dropNew().then(follow)
    void playback.load()
    if (leftBehind.value) void edits.askLeftBehind()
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
watch(workspace, target => {
  // The same Breakdown of the same account goes on: after an expiry, or taken back from an earlier page.
  if (documentFile.value && !opening.value && (target ? target.account.permissionId === owner.value : waiting.value)) {
    if (!target) return sync.detach()
    accountSignal = target.accountSignal
    edits.connect(target)
    if (!playback.video.value) void playback.load()
    if (mode.value === 'view') void follow()
    return
  }
  void open()
}, { immediate: true })

/** The user chose between two versions, or gives up the unsaved edits. */
function keepVersion(version: 'first' | 'second') {
  // Editing can have to come back from another tab first, and that reads Drive again.
  const both = () => JSON.stringify([breakdown.value, sync.snapshot()?.file.sha256Checksum])
  const seen = both()
  return editing.claim(() => sync.resolveDraft(version === 'first' ? 'overwrite' : 'discard', async () => conflict.value && both() === seen))
}
async function discardDraft() {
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
    await askToDiscard(target)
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
function askToDiscard(target: NonNullable<typeof workspace.value>) {
  const signal = leased(untilAny(target.signal, lifetime))
  return sync.resolveDraft('discard', () => ask({
    title: 'Discard draft?',
    message: unconfirmed() ? 'This removes it from this browser. It was sent to Google Drive without an answer. If it arrived, it stays there, and Refresh in your library shows it.'
        : absent.value ? 'It isn’t in Google Drive yet, so this removes everything you entered. This can’t be undone.'
          : 'This removes your unsaved edits from this browser. '
            + (sync.unanswered() ? 'Some of them were sent to Google Drive without an answer, so they can be there already or still arrive.' : 'The Drive copy stays unchanged.'),
    action: 'Discard draft', destructive: true,
  }, signal))
}

const driveLink = computed(() => linked.value && driveUrl(linked.value))

async function authorize(kind: 'video' | 'document', browse = false) {
  const target = workspace.value
  const id = kind === 'video' ? linked.value?.id : props.fileId
  if (!target || !id || managing.value || !/^[\w-]+$/.test(id)) return
  sync.invalidateRead()
  const signal = untilAny(target.signal, lifetime)
  await manage(async () => {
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
      else if (linked.value?.id === id) await playback.load()
    } catch (cause) {
      if (!signal.aborted) {
        const message = explain(cause) ?? 'Picker failed. Retry later.'
        if (kind === 'document') fail(message)
        else playback.status.value = message
      }
    }
  })
}

/** Work during which nothing else on the page can be used. It can outlast the page, which keeps the lease until then. */
async function manage(work: () => Promise<void>) {
  managing.value = true
  choosing.value = false
  try {
    await work()
  } finally {
    managing.value = false
    if (lifetime.aborted) edits.settle()
  }
}
const changeVideo = useDriveVideoChange({
  fileId: props.fileId, edits, workspace, linked, manage, leased, lifetime, fail, replaced,
  blocked: () => managing.value || wrongAccount.value,
  shareAgain() { sharing.value = 'replacement' },
})
async function remove() {
  const listed = documentFile.value
  const target = workspace.value
  if (!target || !listed || !editable.value || managing.value || wrongAccount.value) return
  const signal = leased(untilAny(target.signal, lifetime))
  const { workspace: through, sent } = trackWrites(target)
  let file: DriveFile = listed
  await manage(async () => {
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
      playback.release()
      if (!signal.aborted) await router.replace('/')
    } catch (cause) {
      // The page was left before anything was sent.
      if (signal.aborted && !sent()) return
      tell(about(itemName(file), (!signal.aborted && explain(cause)) || 'The deletion is not confirmed. Check Drive before retrying.'),
        { tone: 'error', signal: target.accountSignal })
    }
  })
}
</script>

<template>
  <DriveBar :file-id="fileId" :edits="edits" :link="link" :mode="mode" :printing="printing" :shown="shown" :opening="opening" :managing="managing"
    :wrong-account="wrongAccount" :waiting="waiting" :status="status" :save-state="saveState"
    @edit="go('edit')" @authorize="authorize('document', $event)" @retry="open()" @recover="editing.claim(() => {})" @discard="discardDraft"
    @refresh="refresh" @save="saveNow" @share="sync.invalidateRead(); sharing = 'share'" @copy="startCopy" />
  <DriveShare v-if="sharing && workspace && documentFile && !wrongAccount" :workspace="workspace"
    :document="documentFile" :video="linked" :video-keys="videoKeys" :replacement="sharing === 'replacement'" @close="sharing = undefined; refresh()" />
  <SaveCopy v-if="copying && workspace && documentFile && breakdown && !wrongAccount" :workspace="workspace"
    :document="documentFile" :video-keys="videoKeys" :persist="playback.persisted.value" @close="copying = false; refresh()" />
  <DriveVideoDialog v-if="choosing && workspace && editable && (!dirty || absent) && !wrongAccount"
    :workspace="workspace" :replacing="!!breakdown?.video" @cancel="choosing = false" @choose="changeVideo" />
  <TwoVersions v-if="conflict && shown && breakdown && theirs" :busy="saving || deciding || !workspace" :signal="workspace?.signal"
    :first="{ label: 'Your version on this device', breakdown, unavailable: editable ? undefined : 'You can’t change this Breakdown in Google Drive any more.' }"
    :second="{ label: 'The version in Google Drive', breakdown: theirs }" @keep="keepVersion" />
  <div :inert="managing || frozen" style="display: contents">
    <component :is="printing ? BreakdownPrintView : screens[conflict ? 'view' : mode]" :key="videoRevision"
      v-if="shown">
      <template #status><SaveStatus v-if="saveState" :state="saveState.state">{{ saveState.text }}</SaveStatus></template>
    </component>
  </div>
</template>
