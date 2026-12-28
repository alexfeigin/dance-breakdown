<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowLeft } from '@fortawesome/free-solid-svg-icons'
import { breakdownTitle } from '../lib/wording'
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useOpenBreakdown } from '../composables/openBreakdown'
import type { ImagePart } from '../lib/breakdown/splitParts'
import { tell } from '../composables/messages'
import HandoutParts from '../components/HandoutParts.vue'
import HandoutSheet from '../components/HandoutSheet.vue'
import HandoutStage from '../components/HandoutStage.vue'
import { clone } from '../lib/clone'
import { downloadUrl } from '../lib/browser'

const open = useOpenBreakdown()
const breakdown = computed(() => open.breakdown)
/** Call it before waiting for anything, because the page can belong to another account by the time something fails. */
function onFailure() {
  const title = '“' + breakdownTitle(breakdown.value.title) + '”'
  const signal = open.accountSignal
  return (what: string, next: string) => tell(what + ' of ' + title + ' ' + next, { tone: 'error', signal })
}
const print = () => window.print()

const busy = ref(false)
/** Draws them off-screen. */
const stage = useTemplateRef('stage')
const images = ref<ImagePart[]>([])
let prepared: Promise<ImagePart[]> | null = null

async function render() {
  const result = await stage.value!.render(clone(breakdown.value))
  images.value.forEach(p => URL.revokeObjectURL(p.url))
  images.value = result
  return result
}
/** Render once per version of the Breakdown. */
function prepare(): Promise<ImagePart[]> {
  if (prepared) return prepared
  const request = prepared = render().catch(error => {
    if (prepared === request) prepared = null
    throw error
  })
  return request
}
watch(() => JSON.stringify(breakdown.value), () => { prepared = null })
onBeforeUnmount(() => images.value.forEach(p => URL.revokeObjectURL(p.url)))

const download = (part: ImagePart) => downloadUrl(part.fileName, part.url)
const canCopyImages = typeof ClipboardItem !== 'undefined' && Boolean(navigator.clipboard?.write)
const canShareFiles =
  typeof navigator.canShare === 'function' &&
  navigator.canShare({ files: [new File([''], 'x.png', { type: 'image/png' })] })

/* ---------- the parts dialog ---------- */
const sending = ref(false)

/** Marks through the ref, so the buttons follow. Only one part is on the clipboard. */
function markCopied(number: number) {
  images.value.forEach(p => (p.copied = p.number === number))
}

async function copyPart(part: ImagePart) {
  const failed = onFailure()
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': part.blob })])
    markCopied(part.number)
    tell(`Part ${part.number} copied. Paste it into WhatsApp`)
  } catch {
    failed('The image', 'wasn’t copied. Use Download instead.')
  }
}

/* ---------- toolbar actions ---------- */
async function copyImage() {
  const failed = onFailure()
  busy.value = true
  const parts = prepare()
  try {
    if (!canCopyImages) throw new Error('unsupported')
    // Copy part 1 straight away. Handing ClipboardItem a promise keeps Safari
    // treating the write as part of the click.
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': parts.then(p => p[0].blob) })])
    const all = await parts
    markCopied(1)
    if (all.length === 1) tell('Image copied. Paste it into WhatsApp')
    else sending.value = true
  } catch {
    try {
      const all = await parts
      if (all.length > 1) sending.value = true
      else {
        download(all[0])
        tell('Couldn’t copy here, so the image was downloaded instead')
      }
    } catch {
      failed('The image', 'couldn’t be made. Try again, or use Print instead.')
    }
  } finally {
    busy.value = false
  }
}

async function shareImages() {
  const failed = onFailure()
  busy.value = true
  try {
    // The Breakdown can be gone after the wait.
    const { title } = breakdown.value
    const files = (await prepare()).map(p => new File([p.blob], p.fileName, { type: 'image/png' }))
    await navigator.share({ files, title })
  } catch (error) {
    if ((error as Error).name !== 'AbortError') failed('The images', 'weren’t shared. Use Download PNG instead, and send the files yourself.')
  } finally {
    busy.value = false
  }
}

async function downloadImages() {
  const failed = onFailure()
  busy.value = true
  try {
    for (const part of await prepare()) {
      download(part)
      await new Promise(r => setTimeout(r, 250)) // browsers drop rapid-fire downloads
    }
  } catch {
    failed('The image', 'couldn’t be made. Try again, or use Print instead.')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="page print-page">
    <div class="no-print bar">
      <RouterLink :to="open.address(open.back)" class="back"><FontAwesomeIcon :icon="faArrowLeft" /> Back to {{ open.back === 'edit' ? 'editor' : 'Breakdown' }}</RouterLink>
      <div class="bar-actions">
        <button type="button" class="primary" :disabled="busy" @click="copyImage">
          {{ busy ? 'Creating image…' : 'Copy image' }}
        </button>
        <button v-if="canShareFiles" type="button" :disabled="busy" @click="shareImages">Share…</button>
        <button type="button" :disabled="busy" @click="downloadImages">Download PNG</button>
        <button type="button" @click="print">Print</button>
      </div>
    </div>
    <HandoutSheet :breakdown="breakdown" />
    <HandoutStage ref="stage" class="no-print" />
    <HandoutParts v-if="sending" class="no-print" :images="images" :can-copy="canCopyImages" :can-share="canShareFiles"
      @copy="copyPart" @download="download" @download-all="downloadImages" @share="shareImages" @close="sending = false" />
  </div>
</template>

<style scoped>
.print-page { max-width: 820px; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.back { font-weight: 600; font-size: 14px; text-decoration: none; }
.back svg { margin-right: 5px; }
.bar-actions { display: flex; gap: 8px; flex-wrap: wrap; }
@media print {
  .no-print { display: none !important; }
  .print-page { padding: 0; max-width: none; }
}
</style>
