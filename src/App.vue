<script setup lang="ts">
import { computed, watchEffect } from 'vue'
import { useRoute } from 'vue-router'
import { findPlan, saveStatus, state } from './composables/store'
import { flashMessage } from './composables/flash'

const route = useRoute()

const statusText = computed(() => {
  if (flashMessage.value) return flashMessage.value
  switch (saveStatus.value) {
    case 'loading':
      return 'Loading…'
    case 'saving':
      return 'Saving…'
    case 'saved':
      return 'Saved on this browser'
    default:
      return 'Not saved — export a backup'
  }
})

watchEffect(() => {
  const id = route.params.id
  const plan = typeof id === 'string' ? findPlan(id) : undefined
  const page = plan?.title || (route.meta.title as string | undefined)
  document.title = page ? `${page} · WCS Sequence Planner` : 'WCS Sequence Planner'
})
</script>

<template>
  <header class="app-bar" :class="{ 'no-print': true }">
    <div class="app-bar-inner">
      <RouterLink to="/" class="brand"><span class="logo" aria-hidden="true">W</span>WCS Sequence Planner</RouterLink>
      <nav aria-label="Main">
        <RouterLink to="/" :class="{ active: route.name === 'plans' || route.name === 'plan' || route.name === 'view' }">Breakdowns</RouterLink>
        <RouterLink to="/library" active-class="active">Library</RouterLink>
      </nav>
      <span class="status" :class="{ error: saveStatus === 'error' && !flashMessage }" role="status" aria-live="polite">
        {{ statusText }}
      </span>
    </div>
  </header>
  <div v-if="!state.loaded" class="page muted">Loading your breakdowns…</div>
  <RouterView v-else :key="String(route.params.id ?? route.name)" />
</template>

<style scoped>
.app-bar {
  position: sticky;
  top: 0;
  z-index: 40;
  background: rgba(243, 245, 241, 0.96);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid var(--line);
}
.app-bar-inner {
  max-width: 1260px;
  margin: auto;
  padding: 10px 24px;
  display: flex;
  align-items: center;
  gap: 22px;
}
.brand { display: flex; align-items: center; gap: 9px; font-weight: 700; color: var(--ink); text-decoration: none; letter-spacing: -0.02em; }
.logo { width: 28px; height: 28px; border-radius: 8px; background: var(--accent); color: #fff; display: grid; place-items: center; font-size: 15px; }
nav { display: flex; gap: 4px; }
nav a { padding: 5px 10px; border-radius: 7px; color: var(--muted); text-decoration: none; font-weight: 600; font-size: 14px; }
nav a:hover { color: var(--ink); background: var(--hover); }
nav a.active { color: var(--accent); background: var(--accent-soft); }
.status { margin-left: auto; font-size: 13px; color: var(--muted); text-align: right; }
.status.error { color: var(--danger); font-weight: 600; }
@media (max-width: 600px) {
  .app-bar-inner { padding: 8px 14px; gap: 12px; }
  .brand { font-size: 0; gap: 0; }
  .status { font-size: 12px; }
}
@media print {
  .no-print { display: none !important; }
}
</style>
