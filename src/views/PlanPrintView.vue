<script setup lang="ts">
import { computed } from 'vue'
import { findPlan } from '../composables/store'
import { formatTime } from '../lib/time'

const props = defineProps<{ id: string }>()
const plan = computed(() => findPlan(props.id))
const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map(l => l.trim().replace(/^[-*]\s+/, ''))
    .filter(Boolean)
const print = () => window.print()
</script>

<template>
  <div class="page print-page">
    <div class="no-print bar">
      <RouterLink v-if="plan" :to="{ name: 'plan', params: { id } }">← Back to editor</RouterLink>
      <button v-if="plan" type="button" class="primary" @click="print">Print</button>
    </div>
    <div v-if="!plan" class="empty-state">This plan doesn’t exist. <RouterLink to="/">Back to plans</RouterLink></div>
    <article v-else class="sheet">
      <header>
        <h1>{{ plan.title || 'Untitled plan' }}</h1>
        <p v-if="plan.description" class="desc">{{ plan.description }}</p>
        <p v-if="plan.video?.kind === 'youtube'" class="video">Video: {{ plan.video.url }}</p>
      </header>
      <section v-for="(p, i) in plan.patterns" :key="p.id" class="item">
        <h2>
          <span class="n">{{ i + 1 }}</span>{{ p.title || 'Untitled pattern' }}
          <span v-if="p.timestamp != null" class="time">{{ formatTime(p.timestamp) }}</span>
        </h2>
        <ul v-if="lines(p.notes).length">
          <li v-for="(line, j) in lines(p.notes)" :key="j">{{ line }}</li>
        </ul>
        <div v-if="p.leaders.trim() || p.followers.trim()" class="roles">
          <div v-if="p.leaders.trim()"><strong>Leaders</strong><p>{{ p.leaders.trim() }}</p></div>
          <div v-if="p.followers.trim()"><strong>Followers</strong><p>{{ p.followers.trim() }}</p></div>
        </div>
      </section>
    </article>
  </div>
</template>

<style scoped>
.print-page { max-width: 820px; }
.bar { display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; }
.sheet { background: #fff; border: 1px solid var(--line); border-radius: var(--radius); padding: 36px 40px; }
h1 { margin: 0 0 4px; font-size: 26px; }
.desc { margin: 0; color: var(--muted); }
.video { margin: 4px 0 0; font-size: 13px; color: var(--muted); overflow-wrap: anywhere; }
header { border-bottom: 2px solid var(--ink); padding-bottom: 12px; margin-bottom: 8px; }
.item { padding: 12px 0; border-bottom: 1px solid var(--line); break-inside: avoid; }
.item:last-child { border-bottom: 0; }
h2 { font-size: 17px; margin: 0 0 6px; display: flex; align-items: baseline; gap: 10px; }
.n { display: inline-grid; place-items: center; min-width: 24px; height: 24px; border-radius: 6px; background: var(--accent-soft); color: var(--accent); font-size: 13px; }
.time { margin-left: auto; font-size: 13px; color: var(--muted); font-weight: 500; font-variant-numeric: tabular-nums; }
ul { margin: 0; padding-left: 52px; }
li { margin: 2px 0; }
.roles { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin: 8px 0 0 34px; font-size: 14px; }
.roles p { margin: 2px 0 0; white-space: pre-line; }
@media print {
  .no-print { display: none !important; }
  .print-page { padding: 0; max-width: none; }
  .sheet { border: 0; padding: 0; }
  .n { background: none; border: 1px solid #999; }
}
</style>
