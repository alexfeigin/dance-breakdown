<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Plan } from '../lib/types'
import { applyImport, createPlan, deletePlan, duplicatePlan, routeKey, state } from '../composables/store'
import { exportBackup, exportPlan, parseImport } from '../lib/transfer'
import { downloadText } from '../lib/browser'
import { fileSlug } from '../lib/markdown'
import { flash } from '../composables/flash'
import DropMenu from '../components/DropMenu.vue'

const router = useRouter()
const search = ref('')
const plans = computed(() => {
  const q = search.value.trim().toLowerCase()
  return [...state.plans]
    .filter(
      p =>
        !q ||
        p.title.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.song.toLowerCase().includes(q) ||
        p.patterns.some(x => x.title.toLowerCase().includes(q)),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
})

function newPlan() {
  const plan = createPlan()
  router.push({ name: 'plan', params: { id: plan.id }, query: { new: '1' } })
}
function duplicate(plan: Plan) {
  duplicatePlan(plan)
  flash('Breakdown duplicated')
}
function remove(plan: Plan) {
  if (!confirm(`Delete “${plan.title}”? This can’t be undone.`)) return
  deletePlan(plan)
  flash('Breakdown deleted')
}
function exportOne(plan: Plan) {
  downloadText(fileSlug(plan.title) + '.json', JSON.stringify(exportPlan(plan), null, 2), 'application/json')
}
function exportAll() {
  const stamp = new Date().toISOString().slice(0, 10)
  downloadText(`dance-breakdown-backup-${stamp}.json`, JSON.stringify(exportBackup(state.plans, state.library), null, 2), 'application/json')
}
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const result = applyImport(parseImport(JSON.parse(await file.text())))
    const parts = [`${result.plans} ${result.plans === 1 ? 'breakdown' : 'breakdowns'}`]
    if (result.library) parts.push(`${result.library} library ${result.library === 1 ? 'pattern' : 'patterns'}`)
    flash('Imported ' + parts.join(' and '), 3500)
  } catch (error) {
    alert(error instanceof SyntaxError ? 'That file isn’t valid JSON.' : (error as Error).message)
  }
}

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
  <div class="page">
    <div class="toolbar">
      <div>
        <h1>Breakdowns</h1>
        <p class="muted sub">Build West Coast Swing sequences, take notes per pattern and role, and review them against video.</p>
      </div>
      <div class="actions">
        <input v-if="state.plans.length > 3" v-model="search" type="search" placeholder="Search breakdowns…" aria-label="Search breakdowns" />
        <DropMenu label="Backup" align="right">
          <label class="btn file-option">
            Import a breakdown or backup (.json)…
            <input class="visually-hidden" type="file" accept="application/json,.json" @change="importFile" />
          </label>
          <button type="button" :disabled="!state.plans.length" @click="exportAll">Export everything (.json)</button>
          <p class="hint">Breakdowns are stored only in this browser. Export a backup to move them to another device.</p>
        </DropMenu>
        <button type="button" class="primary" @click="newPlan">+ New breakdown</button>
      </div>
    </div>

    <div v-if="!state.plans.length" class="empty-state">
      You have no breakdowns yet. <button type="button" class="dashed small" @click="newPlan">Create your first breakdown</button>
    </div>
    <div v-else-if="!plans.length" class="empty-state">No breakdowns match “{{ search }}”.</div>

    <ul class="grid">
      <li v-for="plan in plans" :key="plan.id" class="plan-card panel">
        <RouterLink :to="{ name: 'plan', params: { id: routeKey(plan) } }" class="card-link">
          <h2>{{ plan.title || 'Untitled breakdown' }}</h2>
          <p v-if="plan.song || plan.bpm" class="song" :title="plan.song">
            <span class="song-name">♪ {{ plan.song || 'Tempo' }}</span><span v-if="plan.bpm" class="bpm">· {{ plan.bpm }} BPM</span>
          </p>
          <p v-if="plan.description" class="desc">{{ plan.description }}</p>
          <ol class="preview">
            <li v-for="p in plan.patterns.slice(0, 4)" :key="p.id">{{ p.title || 'Untitled pattern' }}</li>
            <li v-if="plan.patterns.length > 4" class="more">+ {{ plan.patterns.length - 4 }} more</li>
          </ol>
        </RouterLink>
        <div class="meta">
          <span>
            {{ plan.patterns.length }} {{ plan.patterns.length === 1 ? 'pattern' : 'patterns' }}
            <template v-if="plan.video"> · {{ plan.video.kind === 'youtube' ? '▶ YouTube' : '▶ Local video' }}</template>
            · {{ relative(plan.updatedAt) }}
          </span>
          <DropMenu compact title="Breakdown actions" align="right">
            <template #label>⋯</template>
            <button type="button" @click="router.push({ name: 'plan', params: { id: routeKey(plan) } })">Open</button>
            <button type="button" @click="router.push({ name: 'view', params: { id: routeKey(plan) } })">View mode</button>
            <button type="button" @click="router.push({ name: 'print', params: { id: routeKey(plan) } })">Printable handout</button>
            <button type="button" @click="duplicate(plan)">Duplicate</button>
            <button type="button" @click="exportOne(plan)">Export (.json)</button>
            <div class="menu-divider" />
            <button type="button" class="danger" @click="remove(plan)">Delete</button>
          </DropMenu>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.toolbar { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; flex-wrap: wrap; margin-bottom: 20px; }
h1 { margin: 0; font-size: clamp(22px, 3vw, 30px); letter-spacing: -0.03em; }
.sub { margin: 2px 0 0; font-size: 14px; }
.actions { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.file-option { width: 100%; justify-content: flex-start; border: 0; font-weight: 500; padding: 8px 10px; }
.file-option:hover { background: var(--hover); }
.hint { font-size: 12px; color: var(--muted); margin: 6px 10px 4px; max-width: 250px; white-space: normal; }
.grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 16px; }
.plan-card { display: flex; flex-direction: column; transition: border-color 0.12s, box-shadow 0.12s; }
.plan-card:hover { border-color: var(--focus); box-shadow: 0 6px 18px rgba(25, 45, 36, 0.07); }
.card-link { display: block; padding: 18px 18px 8px; color: inherit; text-decoration: none; flex: 1; }
.card-link:focus-visible { outline: 3px solid var(--focus); outline-offset: -3px; border-radius: var(--radius); }
h2 { font-size: 18px; margin: 0 0 4px; }
.song { margin: 0 0 6px; font-size: 14px; font-weight: 600; color: var(--accent); display: flex; gap: 5px; white-space: nowrap; }
.song-name { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.song .bpm { color: var(--muted); font-weight: 500; flex: 0 0 auto; }
.desc { margin: 0 0 8px; color: var(--muted); font-size: 14px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.preview { margin: 8px 0 0; padding-left: 22px; font-size: 14px; color: var(--ink); }
.preview .more { list-style: none; margin-left: -22px; color: var(--muted); }
.meta { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px 12px 18px; font-size: 13px; color: var(--muted); border-top: 1px solid var(--line); margin-top: 8px; }
.empty-state { margin-bottom: 16px; }
</style>
