<script setup lang="ts">
import { nextTick, ref, shallowRef, useTemplateRef } from 'vue'
import { toBlob } from 'html-to-image'
import { fileSlug } from '../lib/breakdown/markdown'
import { partRange, splitIntoParts, type ImagePart } from '../lib/breakdown/splitParts'
import type { ReadonlyBreakdown } from '../lib/breakdown/types'
import HandoutSheet from './HandoutSheet.vue'

/**
 * Draws the handout as images for WhatsApp & co., off-screen and at a fixed, phone-friendly width. A Breakdown
 * taller than `MAX_PART_HEIGHT` is split between Segments into several, so that none gets shrunk to an unreadable
 * size in a chat.
 */
const IMAGE_WIDTH = 540
const MAX_PART_HEIGHT = Math.round(IMAGE_WIDTH * 1.9)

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

/** What is being drawn. */
const breakdown = shallowRef<ReadonlyBreakdown>()
/** The Segments of each image, once the heights are known. */
const parts = ref<number[][]>([])
const wholeSheet = useTemplateRef('wholeSheet')
const continuedSheet = useTemplateRef('continuedSheet')
const sheets: (InstanceType<typeof HandoutSheet> | null)[] = []

function split(): number[][] {
  if (!wholeSheet.value || !continuedSheet.value) return [[]]
  const { headerHeight, itemHeights, bottomPadding } = wholeSheet.value.measure()
  if (!itemHeights.length) return [[]]
  return splitIntoParts({
    itemHeights, headerHeight,
    continuedHeaderHeight: continuedSheet.value.measure().height - bottomPadding,
    maxHeight: MAX_PART_HEIGHT - bottomPadding,
  })
}

defineExpose({
  /** The images of this version, which nothing may change meanwhile. The caller frees their URLs. */
  async render(version: ReadonlyBreakdown): Promise<ImagePart[]> {
    breakdown.value = version
    parts.value = []
    try {
      await nextTick()
      await document.fonts?.ready
      parts.value = split()
      await nextTick()
      const total = parts.value.length
      const slug = fileSlug(version.title)
      const images: ImagePart[] = []
      for (const [i, sheet] of sheets.filter(sheet => !!sheet).entries()) {
        const blob = await toBlob(sheet.root!, {
          pixelRatio: 2,
          backgroundColor: '#ffffff',
          cacheBust: true,
          includeStyleProperties: stylePropsWithoutHeight(),
        })
        if (!blob) throw new Error('Rendering failed')
        images.push({
          number: i + 1,
          label: partRange(parts.value[i]),
          blob,
          url: URL.createObjectURL(blob),
          fileName: total > 1 ? `${slug}-${i + 1}-of-${total}.png` : `${slug}.png`,
          copied: false,
        })
      }
      return images
    } finally {
      breakdown.value = undefined
    }
  },
})
</script>

<template>
  <div class="stage" aria-hidden="true" :style="{ width: IMAGE_WIDTH + 'px' }">
    <template v-if="breakdown">
      <HandoutSheet ref="wholeSheet" :breakdown="breakdown" image :part="{ number: 1, total: 2 }" />
      <HandoutSheet ref="continuedSheet" :breakdown="breakdown" image :indices="[]" :part="{ number: 2, total: 2 }" />
      <HandoutSheet
        v-for="(indices, i) in parts"
        :key="i"
        :ref="sheet => { sheets[i] = sheet as InstanceType<typeof HandoutSheet> | null }"
        :breakdown="breakdown"
        image
        :indices="indices"
        :part="{ number: i + 1, total: parts.length }"
      />
    </template>
  </div>
</template>

<style scoped>
.stage { position: fixed; left: -10000px; top: 0; pointer-events: none; }
</style>
