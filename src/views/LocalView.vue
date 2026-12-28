<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faLink } from '@fortawesome/free-solid-svg-icons'
import LocalSaveStatus from '../components/LocalSaveStatus.vue'
import TwoVersions from '../components/TwoVersions.vue'
import SlugDialog from '../components/SlugDialog.vue'
import VideoDialog from '../components/VideoDialog.vue'
import { deleteLocal } from '../composables/deleting'
import { driveSession } from '../composables/driveSession'
import { getLocalVideo, releaseLocalVideo, setLocalVideo } from '../composables/localVideos'
import { tell } from '../composables/messages'
import { openBreakdownKey, type OpenBreakdown, type Screen } from '../composables/openBreakdown'
import { useSaveToDrive } from '../composables/saveToDrive'
import { begunHere, dropEmpty, duplicateBreakdown, isEmpty } from '../composables/localBreakdowns'
import { chooseVersion, cutsReplaced, isStored, saveStatus, waitingVersion } from '../composables/store'
import { findBreakdown, nameSlug, routeKey } from '../composables/localUrls'
import { objectKey } from '../lib/objectKey'
import { explain } from '../lib/userFacingError'
import { about, breakdownTitle } from '../lib/wording'
import BreakdownCutView from './BreakdownCutView.vue'
import BreakdownEditorView from './BreakdownEditorView.vue'
import BreakdownPrintView from './BreakdownPrintView.vue'
import BreakdownWatchView from './BreakdownWatchView.vue'

/* A Breakdown kept on this browser. The page stays while its screens change. */
const props = defineProps<{ id: string; screen?: string }>()
const route = useRoute()
const router = useRouter()
const screens = { view: BreakdownWatchView, edit: BreakdownEditorView, cut: BreakdownCutView, print: BreakdownPrintView }
/** The plain address is the editor. */
const screen = computed<Screen>(() => props.screen ? props.screen as Screen : 'edit')
const breakdown = computed(() => findBreakdown(props.id))

/* Bump updatedAt whenever content (anything except updatedAt) is edited here. A newer version from another tab is as stored. */
watch(
  () => breakdown.value && JSON.stringify([breakdown.value.title, breakdown.value.description, breakdown.value.song, breakdown.value.bpm, breakdown.value.video, breakdown.value.patterns]),
  (now, before) => {
    if (breakdown.value && before !== undefined && now !== before && !isStored(breakdown.value)) breakdown.value.updatedAt = Date.now()
  },
)

// Another tab changed the Segments or Cuts. Undo in Cut mode refers to the earlier ones.
watch(cutsReplaced, changed => {
  if (screen.value !== 'cut' || !breakdown.value || !changed.has(breakdown.value.id)) return
  tell('Another tab changed the Cuts of “' + breakdownTitle(breakdown.value.title) + '”, so cutting stopped. Every Cut you made was kept unless the other tab changed it.',
    { tone: 'warning' })
  void router.replace(address('edit'))
})

/* ---------- changed in two places: nothing can be edited until the user chose ---------- */
const other = computed(() => breakdown.value && waitingVersion(breakdown.value))
const choosingVersion = ref(false)
async function keepVersion(version: 'first' | 'second') {
  if (!breakdown.value || !other.value) return
  const title = breakdownTitle(breakdown.value.title)
  choosingVersion.value = true
  try {
    await chooseVersion(other.value, version === 'second')
  } catch (cause) {
    tell(about(title, explain(cause) ?? 'Nothing was replaced. Try again.'), { tone: 'error' })
  } finally {
    choosingVersion.value = false
  }
}

/* ---------- a new one is kept once the user puts something in it, as in Drive ---------- */
const isNew = !!route.query.new
let titleRequested = isNew
/** Also after typing something and removing it again. The address says so too, for a reload. */
const empty = computed(() => isNew && !!breakdown.value && isEmpty(breakdown.value))
watch(empty, now => {
  if (breakdown.value && now !== !!route.query.new) void router.replace({ query: { ...route.query, new: now ? '1' : undefined } })
}, { immediate: true })
onMounted(() => {
  if (!empty.value || !breakdown.value || begunHere(breakdown.value)) return
  dropEmpty(breakdown.value)
  void router.replace({ name: 'breakdowns' })
})
onBeforeUnmount(() => { if (empty.value && breakdown.value && !saving.value) dropEmpty(breakdown.value) })

/* ---------- screens ---------- */
const address = (to: Screen) => ({
  name: 'breakdown', params: { id: breakdown.value ? routeKey(breakdown.value) : props.id, screen: to === 'edit' ? undefined : to },
  query: empty.value ? { new: '1' } : {},
})
/** Links from before the page kept the position have it as ?t=seconds. */
let position = Number(route.query.t) || 0
if (route.query.t) void router.replace({ query: { ...route.query, t: undefined } })

/* ---------- the Video: a file of this device, for as long as the page isn't reloaded ---------- */
const choosing = ref(false)
watch(screen, () => { choosing.value = false })
const file = computed(() => breakdown.value?.video?.kind === 'local' ? getLocalVideo(breakdown.value.id) : null)
/** This browser can't play the file. */
const unplayable = ref(false)
watch(file, () => { unplayable.value = false })
function useFile(chosen: File) {
  if (breakdown.value && setLocalVideo(breakdown.value.id, chosen)) breakdown.value.video = { kind: 'local', fileName: chosen.name }
}
function openFile(chosen: File) {
  choosing.value = false
  useFile(chosen)
}
function detach() {
  choosing.value = false
  if (!breakdown.value) return
  void releaseLocalVideo(breakdown.value.id)
  breakdown.value.video = null
}
const video: OpenBreakdown['video'] = {
  get source() { return file.value && !unplayable.value ? { url: file.value.url, name: file.value.name, note: 'local playback' } : undefined },
  get problem() {
    const linked = breakdown.value?.video
    if (linked?.kind !== 'local' || (file.value && !unplayable.value)) return undefined
    return {
      text: unplayable.value ? 'This browser can’t play ' + linked.fileName + '. Open a file in another video format, such as MP4.'
        : 'This Breakdown uses ' + linked.fileName + '. Local Videos stay on your device, so it needs to be re-opened after a reload.',
      ways: [{ label: 'Re-open Video', primary: true, file: useFile }],
    }
  },
  failed(url) { if (url === file.value?.url) unplayable.value = true },
  choose() { choosing.value = true },
}

/* ---------- Drive ---------- */
const { save, saving } = useSaveToDrive()
const { connecting, prepare } = driveSession
onMounted(prepare)

/* ---------- URL: made from the title the first time it is named, then kept ---------- */
const slugDialog = useTemplateRef('slugDialog')

provide(openBreakdownKey, {
  get breakdown() { return breakdown.value! },
  get editable() { return !other.value },
  canDelete: true,
  get unavailable() { return { delete: saving.value ? 'It is being saved to Google Drive.' : undefined } },
  segmentKey: objectKey,
  address,
  go(to, time) {
    position = time ?? 0
    void router.push(address(to))
  },
  startAt: () => position,
  back: 'edit',
  startInTitle() {
    const start = titleRequested
    titleRequested = false
    return start
  },
  /** The URL then switches over (see App.vue). */
  editingTitle(typing) {
    if (!typing && breakdown.value && nameSlug(breakdown.value)) tell('Breakdown URL set from its name')
  },
  duplicate() {
    const copy = duplicateBreakdown(breakdown.value!)
    void router.push({ name: 'breakdown', params: { id: routeKey(copy) } })
    tell('Breakdown duplicated')
  },
  async remove() {
    if (breakdown.value && await deleteLocal(breakdown.value)) void router.push({ name: 'breakdowns' })
  },
  video,
})
</script>

<template>
  <div v-if="!breakdown" class="page">
    <div class="empty-state">
      This Breakdown isn’t here. If it was deleted, look in the <RouterLink to="/trash">Trash</RouterLink>. <RouterLink to="/">Back to your Breakdowns</RouterLink>
    </div>
  </div>
  <TwoVersions v-if="breakdown && other" :busy="choosingVersion" :first="{ label: 'The version on screen', breakdown }"
    :second="{ label: 'The other version', breakdown: other.record.value }" @keep="keepVersion" />
  <component :is="screens[other && screen !== 'print' ? 'view' : screen]" v-if="breakdown">
    <template #status><LocalSaveStatus /></template>
    <template #actions>
      <button type="button" :disabled="!!saving || !!other || connecting || saveStatus === 'saving'" @click="save(breakdown)">Save to Google Drive</button>
      <button v-if="connecting" type="button" @click="driveSession.cancel">Cancel sign-in</button>
    </template>
    <template #more>
      <button type="button" @click="slugDialog?.show()"><FontAwesomeIcon :icon="faLink" fixed-width /> Edit URL…</button>
    </template>
  </component>
  <VideoDialog v-if="choosing && breakdown && !other && screen === 'edit'" :replacing="!!breakdown.video" file="Open a Video from this device" hint="It stays on this device"
    @cancel="choosing = false" @open="openFile" @detach="detach" />
  <SlugDialog v-if="breakdown" ref="slugDialog" :breakdown="breakdown" />
</template>
