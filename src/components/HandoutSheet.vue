<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import type { ReadonlyBreakdown } from '../lib/breakdown/types'
import { formatTime } from '../lib/video/time'
import { noteLines, songLine } from '../lib/breakdown/markdown'
import { breakdownTitle, segmentTitle } from '../lib/wording'

/**
 * The printable handout. Renders every Segment by default, or a subset
 * (`indices`) as one part of a multi-image export.
 */
const props = defineProps<{
  breakdown: ReadonlyBreakdown
  /** Segment indices to show; all when omitted. */
  indices?: number[]
  /** Which part this is, for multi-image exports. */
  part?: { number: number; total: number }
  /** Tighter padding for images. */
  image?: boolean
}>()

const root = useTemplateRef('root')
const items = useTemplateRef<HTMLElement[]>('items')
defineExpose({
  root,
  /** How high it is on the page, and what is in it, to split a long handout. */
  measure() {
    const sheet = root.value!.getBoundingClientRect()
    const boxes = (items.value ?? []).map(item => item.getBoundingClientRect()).sort((a, b) => a.top - b.top)
    return {
      height: sheet.height,
      headerHeight: boxes.length ? boxes[0].top - sheet.top : sheet.height,
      itemHeights: boxes.map(box => box.height),
      bottomPadding: boxes.length ? sheet.bottom - boxes.at(-1)!.bottom : 0,
    }
  },
})

const shown = computed(() =>
  (props.indices ?? props.breakdown.patterns.map((_, i) => i)).map(i => ({ index: i, segment: props.breakdown.patterns[i] })),
)
const fullHeader = computed(() => !props.part || props.part.number === 1)
</script>

<template>
  <article ref="root" class="sheet" :class="{ image }">
    <header v-if="fullHeader" class="full">
      <div class="title-row">
        <h1>{{ breakdownTitle(breakdown.title) }}</h1>
        <span v-if="part && part.total > 1" class="part-label">Part 1 of {{ part.total }}</span>
      </div>
      <p v-if="songLine(breakdown)" class="song">{{ songLine(breakdown) }}</p>
      <p v-if="breakdown.description" class="desc">{{ breakdown.description }}</p>
    </header>
    <header v-else class="continued">
      <span class="cont-title">{{ breakdownTitle(breakdown.title) }} <span class="muted">(continued)</span></span>
      <span class="part-label">Part {{ part!.number }} of {{ part!.total }}</span>
    </header>
    <section v-for="{ index, segment: p } in shown" :key="p.id" ref="items" class="item">
      <h2>
        <span class="n">{{ index + 1 }}</span>{{ segmentTitle(p.title) }}
        <span v-if="p.timestamp != null" class="time">{{ formatTime(p.timestamp, false) }}</span>
      </h2>
      <ul v-if="noteLines(p.notes).length">
        <li v-for="(line, j) in noteLines(p.notes)" :key="j">{{ line }}</li>
      </ul>
      <div
        v-if="p.leaders.trim() || p.followers.trim()"
        class="roles"
        :class="{ single: !p.leaders.trim() || !p.followers.trim() }"
      >
        <div v-if="p.leaders.trim()" class="role"><strong>Leaders</strong><p>{{ p.leaders.trim() }}</p></div>
        <div v-if="p.followers.trim()" class="role"><strong>Followers</strong><p>{{ p.followers.trim() }}</p></div>
      </div>
    </section>
  </article>
</template>

<style scoped>
.sheet { background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 36px 40px; color: var(--ink); }
.sheet.image {
  border: 0;
  border-radius: 0;
  padding: 26px 26px 20px;
}
.title-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
h1 { margin: 0 0 4px; font-size: 26px; }
.part-label {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 650;
  color: var(--accent);
  background: var(--accent-soft);
  border-radius: 999px;
  padding: 2px 9px;
  margin-top: 4px;
}
.song { margin: 0 0 2px; font-weight: 600; }
.desc { margin: 0; color: var(--muted); }
header.full { border-bottom: 2px solid var(--ink); padding-bottom: 12px; margin-bottom: 8px; }
header.continued {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 2px solid var(--ink);
  padding-bottom: 8px;
  margin-bottom: 4px;
}
.cont-title { font-weight: 700; font-size: 15px; }
.cont-title .muted { font-weight: 500; }
.item { padding: 12px 0; border-bottom: 1px solid var(--line); break-inside: avoid; }
.item:last-child { border-bottom: 0; }
h2 { font-size: 17px; margin: 0 0 6px; display: flex; align-items: baseline; gap: 10px; }
.n { display: inline-grid; place-items: center; min-width: 24px; min-height: 24px; border-radius: 6px; background: var(--accent-soft); color: var(--accent); font-size: 13px; }
.time { margin-left: auto; font-size: 13px; color: var(--muted); font-weight: 500; font-variant-numeric: tabular-nums; }
ul { margin: 0; padding-left: 52px; }
li { margin: 2px 0; }
.roles { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 8px 0 0 34px; font-size: 14px; }
.roles.single { grid-template-columns: 1fr; }
.role { min-width: 0; }
.roles p { margin: 2px 0 0; white-space: pre-line; overflow-wrap: anywhere; }
.image ul { padding-left: 46px; }
/* Images are phone-width: keep roles side by side, but in a full-width box
   with a divider so each column gets as much room as possible. */
.image .roles {
  margin: 8px 0 0;
  gap: 0;
  background: #f5f8f5;
  border-radius: 8px;
  padding: 8px 0;
  line-height: 1.4;
}
.image .role { padding: 0 12px; }
.image .role + .role { border-left: 1px solid var(--line); }
.image .role strong { color: var(--accent); font-size: 13px; }
/* On a phone's screen, more room for the text. Paper and images keep their margins. */
@media screen and (max-width: 600px) {
  .sheet:not(.image) { padding: 20px 18px; }
  .sheet:not(.image) h1 { line-height: 1.25; }
}
@media print {
  .sheet { border: 0; padding: 0; }
  .n { background: none; border: 1px solid #999; }
}
</style>
