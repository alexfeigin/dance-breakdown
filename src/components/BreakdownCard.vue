<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faFolder, faMusic, faPlay } from '@fortawesome/free-solid-svg-icons'
import type { Breakdown, VideoRef } from '../lib/breakdown/types'
import { differentFileName, listedSegments, tileTitle } from '../lib/breakdown/lookalikes'
import { count, segmentTitle } from '../lib/wording'

defineProps<{
  to: RouteLocationRaw
  fileName?: string
  /** Where it is, when tiles from several folders are shown together. */
  folder?: string
  /** What tells it apart from a tile that otherwise looks the same. */
  detail?: string
  /** Undefined while loading, null when the preview could not be read. */
  breakdown?: Breakdown | null
  /** What it has that isn't saved yet, or waits for the user. */
  waiting?: string
  /** It opens as soon as Drive is connected again. */
  opening?: boolean
}>()

const source: Record<VideoRef['kind'], string> = { drive: 'Drive Video', local: 'Local Video' }

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
function relative(ts: number): string {
  const minutes = Math.round((Date.now() - ts) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  return dateFormat.format(ts)
}
</script>

<template>
  <li class="breakdown-card panel footer-tile">
    <RouterLink :to="to" class="card-link" :aria-busy="opening || breakdown === undefined">
      <h2>{{ tileTitle(breakdown?.title, fileName) }}</h2>
      <p v-if="folder" class="filename"><FontAwesomeIcon :icon="faFolder" /> {{ folder }}</p>
      <template v-if="breakdown">
        <p v-if="differentFileName(fileName, breakdown.title)" class="filename">{{ fileName }}</p>
        <p v-if="waiting" class="detail">{{ waiting }}</p>
        <p v-if="detail" class="detail">{{ detail }}</p>
        <p v-if="breakdown.song || breakdown.bpm" class="song" :title="breakdown.song">
          <FontAwesomeIcon :icon="faMusic" /><span class="song-name">{{ breakdown.song || 'Tempo' }}</span><span v-if="breakdown.bpm" class="bpm">· {{ breakdown.bpm }} BPM</span>
        </p>
        <p v-if="breakdown.description" class="desc">{{ breakdown.description }}</p>
        <ol class="preview">
          <li v-for="p in breakdown.patterns.slice(0, listedSegments)" :key="p.id">{{ segmentTitle(p.title) }}</li>
          <li v-if="breakdown.patterns.length > listedSegments" class="more">+ {{ breakdown.patterns.length - listedSegments }} more</li>
        </ol>
      </template>
    </RouterLink>
    <div v-if="breakdown" class="meta">
      <span v-if="opening" role="status">Opening…</span>
      <span v-else>
        {{ count(breakdown.patterns.length, 'Segment') }}
        <template v-if="breakdown.video"> · <span class="part"><FontAwesomeIcon :icon="faPlay" /> {{ source[breakdown.video.kind] }}</span></template>
        · <span class="part">{{ relative(breakdown.updatedAt) }}</span>
      </span>
      <slot />
    </div>
    <div v-else class="meta">{{ opening ? 'Opening…' : breakdown === null ? 'Preview unavailable' : 'Loading preview…' }}<slot /></div>
  </li>
</template>

<style scoped>
.filename { margin: 0 0 8px; font-size: 13px; color: var(--muted); }
.detail { margin: 0 0 8px; font-size: 13px; font-weight: 600; }
.breakdown-card { overflow-wrap: anywhere; transition: border-color 0.12s, box-shadow 0.12s; }
.breakdown-card:hover { border-color: var(--focus); box-shadow: 0 6px 18px rgba(25, 45, 36, 0.07); }
.card-link { display: block; padding: 18px 18px 8px; color: inherit; text-decoration: none; }
.card-link:focus-visible { outline: 3px solid var(--focus); outline-offset: -3px; border-radius: var(--radius); }
h2 { font-size: 18px; margin: 0 0 4px; }
.song { margin: 0 0 6px; font-size: 14px; font-weight: 600; color: var(--accent); display: flex; align-items: center; gap: 5px; white-space: nowrap; }
.song svg { flex: none; font-size: 12px; }
.song-name { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.song .bpm { color: var(--muted); font-weight: 500; flex: 0 0 auto; }
.desc { margin: 0 0 8px; color: var(--muted); font-size: 14px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.preview { margin: 8px 0 0; padding-left: 22px; font-size: 14px; color: var(--ink); }
.preview .more { list-style: none; margin-left: -22px; color: var(--muted); }
.meta { display: flex; align-items: center; justify-content: space-between; padding: 8px 5px 8px 18px; font-size: 13px; line-height: 1.35; color: var(--muted); border-top: 1px solid var(--line); margin-top: 8px; }
/* A line breaks between two facts, never inside one. */
.part { white-space: nowrap; }
.part svg { font-size: 9px; vertical-align: 1px; }
</style>
