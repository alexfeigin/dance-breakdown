<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faArrowLeft, faCheck } from '@fortawesome/free-solid-svg-icons'
import { breakdownTitle } from '../lib/wording'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { toBlob } from 'html-to-image'
import { useDriveView } from '../composables/driveView'
import { findBreakdown, routeKey } from '../composables/store'
import type { Breakdown } from '../lib/types'
import { fileSlug } from '../lib/markdown'
import { partRange, splitIntoParts } from '../lib/splitParts'
import AppDialog from '../components/AppDialog.vue'
import { tell } from '../composables/messages'
import HandoutSheet from '../components/HandoutSheet.vue'

const props = defineProps<{ id: string }>()
const route = useRoute()
const drive = useDriveView()
const breakdown = computed(() => drive?.breakdown ?? findBreakdown(props.id))
/** Call it before waiting for anything, because the page can belong to another account by the time something fails. */
function onFailure() {
  const title = '“' + breakdownTitle(breakdown.value?.title) + '”'
  const signal = drive?.accountSignal
  return (what: string, next: string) => tell(what + ' of ' + title + ' ' + next, { tone: 'error', signal })
}
const back = computed(() => drive ? { name: 'drive', params: { fileId: props.id }, query: route.query }
  : { name: 'breakdown', params: { id: breakdown.value && routeKey(breakdown.value) } })
const print = () => window.print()

/*
 * Images for WhatsApp & co. are rendered off-screen at a fixed, phone-friendly
 * width. A Breakdown taller than MAX_PART_HEIGHT is split (between Segments) into
 * several images, so none gets shrunk to unreadable size in a chat.
 */
const IMAGE_WIDTH = 540
const MAX_PART_HEIGHT = Math.round(IMAGE_WIDTH * 1.9)

interface ImagePart {
  number: number
  label: string
  blob: Blob
  url: string
  fileName: string
  copied: boolean
}

/*
 * html-to-image copies every computed style onto its clone, including each
 * box's measured height, but it also shrinks font sizes by a hair, so text can
 * wrap onto fewer lines in the image and leave blank space inside fixed-height
 * boxes. Leaving heights (and pixel grid rows) out lets boxes fit their text.
 */
let styleProps: string[] | null = null
const stylePropsWithoutHeight = () =>
  (styleProps ??= Array.from(getComputedStyle(document.documentElement)).filter(
    // grid-template-rows comes back resolved to pixels, which pins grid rows too.
    name => !['height', 'block-size', 'grid-template-rows'].includes(name),
  ))

const busy = ref(false)
const staging = ref(false)
const stageParts = ref<number[][]>([])
const measureSheet = ref<InstanceType<typeof HandoutSheet>>()
const continuedSheet = ref<InstanceType<typeof HandoutSheet>>()
const stage = ref<HTMLElement>()
const images = ref<ImagePart[]>([])
let prepared: Promise<ImagePart[]> | null = null

const el = (sheet?: InstanceType<typeof HandoutSheet>) => sheet?.$el as HTMLElement | undefined

function measure(): number[][] {
  const sheet = el(measureSheet.value)
  const continued = el(continuedSheet.value)
  if (!sheet || !continued) return [[]]
  const items = [...sheet.querySelectorAll<HTMLElement>('.item')].map(item => item.getBoundingClientRect())
  if (!items.length) return [[]]
  const top = sheet.getBoundingClientRect().top
  const bottomPadding = sheet.getBoundingClientRect().bottom - items[items.length - 1].bottom
  return splitIntoParts({
    itemHeights: items.map(r => r.height),
    headerHeight: items[0].top - top,
    continuedHeaderHeight: continued.getBoundingClientRect().height - bottomPadding,
    maxHeight: MAX_PART_HEIGHT - bottomPadding,
  })
}

/** What the images show. An update from Drive or another tab must not mix two versions. */
const pictured = shallowRef<Breakdown>()

async function render(): Promise<ImagePart[]> {
  pictured.value = JSON.parse(JSON.stringify(breakdown.value))
  staging.value = true
  stageParts.value = []
  try {
    await nextTick()
    await document.fonts?.ready
    stageParts.value = measure()
    await nextTick()
    const total = stageParts.value.length
    const slug = fileSlug(pictured.value?.title ?? 'breakdown')
    const result: ImagePart[] = []
    const sheets = [...(stage.value?.querySelectorAll<HTMLElement>('[data-part]') ?? [])]
    for (const [i, sheet] of sheets.entries()) {
      const blob = await toBlob(sheet, {
        pixelRatio: 2,
        backgroundColor: '#ffffff',
        cacheBust: true,
        includeStyleProperties: stylePropsWithoutHeight(),
      })
      if (!blob) throw new Error('Rendering failed')
      result.push({
        number: i + 1,
        label: partRange(stageParts.value[i]),
        blob,
        url: URL.createObjectURL(blob),
        fileName: total > 1 ? `${slug}-${i + 1}-of-${total}.png` : `${slug}.png`,
        copied: false,
      })
    }
    images.value.forEach(p => URL.revokeObjectURL(p.url))
    images.value = result
    return result
  } finally {
    staging.value = false
  }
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

function download(part: ImagePart) {
  const a = document.createElement('a')
  a.href = part.url
  a.download = part.fileName
  a.click()
}
const canCopyImages = typeof ClipboardItem !== 'undefined' && Boolean(navigator.clipboard?.write)
const canShareFiles =
  typeof navigator.canShare === 'function' &&
  navigator.canShare({ files: [new File([''], 'x.png', { type: 'image/png' })] })

/* ---------- the parts dialog ---------- */
/** The part after the one on the clipboard. It has the main button, so the order is easy to follow. */
const nextPart = computed(() => canCopyImages ? images.value[images.value.findIndex(p => p.copied) + 1] : undefined)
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
    const files = (await prepare()).map(p => new File([p.blob], p.fileName, { type: 'image/png' }))
    await navigator.share({ files, title: breakdown.value?.title })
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
      <RouterLink v-if="breakdown" :to="back" class="back"><FontAwesomeIcon :icon="faArrowLeft" /> Back to {{ drive ? 'Breakdown' : 'editor' }}</RouterLink>
      <div v-if="breakdown" class="bar-actions">
        <button type="button" class="primary" :disabled="busy" @click="copyImage">
          {{ busy ? 'Creating image…' : 'Copy image' }}
        </button>
        <button v-if="canShareFiles" type="button" :disabled="busy" @click="shareImages">Share…</button>
        <button type="button" :disabled="busy" @click="downloadImages">Download PNG</button>
        <button type="button" @click="print">Print</button>
      </div>
    </div>
    <div v-if="!breakdown" class="empty-state">This Breakdown doesn’t exist (it may have been deleted). <RouterLink to="/">Back to your Breakdowns</RouterLink></div>
    <HandoutSheet v-else :breakdown="breakdown" />

    <!-- Off-screen render area for images. -->
    <div v-if="pictured && staging" ref="stage" class="stage no-print" aria-hidden="true" :style="{ width: IMAGE_WIDTH + 'px' }">
      <HandoutSheet ref="measureSheet" :breakdown="pictured" image :part="{ number: 1, total: 2 }" />
      <HandoutSheet ref="continuedSheet" :breakdown="pictured" image :indices="[]" :part="{ number: 2, total: 2 }" />
      <HandoutSheet
        v-for="(indices, i) in stageParts"
        :key="i"
        :data-part="i + 1"
        :breakdown="pictured"
        image
        :indices="indices"
        :part="{ number: i + 1, total: stageParts.length }"
      />
    </div>

    <AppDialog v-if="sending" class="parts-dialog no-print" aria-labelledby="parts-heading" @close="sending = false">
      <h2 id="parts-heading">Send in {{ images.length }} images</h2>
      <p class="intro">
        This Breakdown is long, so it’s split into {{ images.length }} images that stay readable in WhatsApp.
        <template v-if="images[0]?.copied">
          <strong>Part 1 is already on your clipboard.</strong> Paste it, then come back here and copy the next part.
        </template>
        <template v-else-if="canCopyImages">Copy each part and paste it, in order.</template>
        <template v-else>This browser can’t copy images, so download them and send them in order.</template>
      </p>
      <ol class="parts">
        <li v-for="part in images" :key="part.number" :class="{ copied: part.copied }">
          <img :src="part.url" :alt="`Part ${part.number}`" />
          <div class="part-info">
            <strong>Part {{ part.number }} of {{ images.length }}</strong>
            <span class="muted">{{ part.label }}</span>
          </div>
          <div class="part-actions">
            <button v-if="canCopyImages" type="button" :class="{ primary: part === nextPart }" @click="copyPart(part)">
              <template v-if="part.copied"><FontAwesomeIcon :icon="faCheck" /> Copied</template>
              <template v-else>Copy</template>
            </button>
            <button type="button" class="small quiet" @click="download(part)">Download</button>
          </div>
        </li>
      </ol>
      <div class="dialog-actions">
        <button v-if="canShareFiles" type="button" @click="shareImages">Share all…</button>
        <button type="button" @click="downloadImages">Download all</button>
        <button type="button" :class="{ primary: !nextPart }" @click="sending = false">Done</button>
      </div>
    </AppDialog>
  </div>
</template>

<style scoped>
.print-page { max-width: 820px; }
.bar { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 16px; }
.back { font-weight: 600; font-size: 14px; text-decoration: none; }
.back svg { margin-right: 5px; }
.bar-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.stage { position: fixed; left: -10000px; top: 0; pointer-events: none; }
.parts-dialog { width: min(94vw, 560px); }
.intro { color: var(--muted); }
.intro strong { color: var(--ink); font-weight: 600; }
.parts { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; max-height: 60vh; overflow-y: auto; }
.parts li {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.parts li.copied { border-color: var(--focus); background: #f6faf7; }
.parts img { width: 64px; height: 84px; object-fit: cover; object-position: top; border: 1px solid var(--line); border-radius: 4px; flex: 0 0 auto; background: #fff; }
.part-info { flex: 1; min-width: 0; display: grid; font-size: 14px; }
.part-info .muted { font-size: 13px; }
.part-actions { display: flex; flex-direction: column; align-items: stretch; gap: 4px; }
@media print {
  .no-print { display: none !important; }
  .print-page { padding: 0; max-width: none; }
}
</style>
