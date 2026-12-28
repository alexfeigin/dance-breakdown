<script setup lang="ts">
import { computed, watch, watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ConfirmationDialog from './components/ConfirmationDialog.vue'
import UndoMessage from './components/UndoMessage.vue'
import { ask, confirmation, tell } from './composables/confirmation'
import { downloadText } from './lib/browser'
import { exportBackup } from './lib/transfer'
import { discardDamagedPendingSave, pendingSaveRecovery, findBreakdown, readFailed, routeKey, saveStatus, showBreakdown, state } from './composables/store'
import { flashMessage } from './composables/flash'
import { objectKey } from './lib/objectKey'

const reload = () => location.reload()
function downloadPendingBackup() {
  const data = pendingSaveRecovery.value?.data
  if (!data) return
  const backup = exportBackup(data.breakdowns, data.library, data.folders)
  downloadText('pending-backup.json', JSON.stringify(backup, null, 2), 'application/json')
}

async function confirmDiscardPendingSave() {
  if (!await ask({
    title: 'Discard the unreadable pending save?',
    message: 'Any edits since the last successful save may be lost.',
    action: 'Discard and reload', destructive: true,
  })) return
  try {
    discardDamagedPendingSave()
    reload()
  } catch {
    void tell('Couldn’t discard the pending save', 'Browser storage is unavailable. Check storage access and retry.')
  }
}

const route = useRoute()
const router = useRouter()
router.afterEach((_to, _from, failure) => {
  if (!failure) confirmation.value?.finish(false)
})

watch(() => route.params.id, key => showBreakdown(typeof key === 'string' ? key : undefined), { immediate: true, flush: 'sync' })

/** The Breakdown in the URL, if any. */
const routeBreakdown = computed(() => {
  const key = route.params.id
  return typeof key === 'string' && state.loaded ? findBreakdown(key) : undefined
})
/*
 * Keep the address bar on the Breakdown's current URL: old uuid links, a Breakdown that was
 * just named, or one whose URL was edited. The page is keyed on the Breakdown itself, so this
 * doesn't reload it (the video keeps playing).
 */
watchEffect(() => {
  const breakdown = routeBreakdown.value
  if (breakdown && route.params.id !== routeKey(breakdown)) {
    void router.replace({ name: route.name!, params: { ...route.params, id: routeKey(breakdown) }, query: route.query })
  }
})
const viewKey = computed(() => {
  if (route.params.fileId) return `drive:${route.params.fileId}`
  if (routeBreakdown.value) return `${String(route.name)}:${objectKey(routeBreakdown.value)}`
  return String(route.params.id ?? route.name)
})

const statusText = computed(() => {
  if (readFailed.value) return 'Storage unavailable'
  if (route.name === 'drive') return flashMessage.value || 'Google Drive'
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
  const page = routeBreakdown.value?.title || (route.meta.title as string | undefined)
  document.title = page ? `${page} · Dance Breakdown` : 'Dance Breakdown'
})
</script>

<template>
  <ConfirmationDialog v-if="confirmation" :key="confirmation.id" />
  <header class="app-bar" :class="{ 'no-print': true }">
    <div class="app-bar-inner">
      <RouterLink to="/" class="brand"><span class="logo" aria-hidden="true">D</span>Dance Breakdown</RouterLink>
      <nav aria-label="Main">
        <RouterLink to="/" :class="{ active: route.name !== 'library' }">Breakdowns</RouterLink>
        <RouterLink to="/library" active-class="active">Library</RouterLink>
      </nav>
      <span class="status" :class="{ error: saveStatus === 'error' && !flashMessage }" role="status" aria-live="polite">
        {{ statusText }}
      </span>
    </div>
  </header>
  <div v-if="!state.loaded" class="page muted">Loading your Breakdowns…</div>
  <div v-else-if="readFailed" class="page failed" role="alert">
    <h1>Couldn’t read your local data</h1>
    <template v-if="pendingSaveRecovery?.data">
      <p>Saving is paused. Download a backup of your work, then check browser storage space and access, and reload. If reloading doesn’t restore your work, import the backup in another browser.</p>
      <div class="actions">
        <button class="primary" @click="downloadPendingBackup">Download backup</button>
        <button @click="reload">Reload</button>
      </div>
    </template>
    <template v-else-if="pendingSaveRecovery">
      <p>The pending save is damaged. Download the raw text for manual recovery. It can’t be imported as a backup.</p>
      <div class="actions">
        <button class="primary" @click="downloadText('pending-save.txt', pendingSaveRecovery.raw ?? '')">Download pending save</button>
        <button @click="confirmDiscardPendingSave">Discard damaged save and reload</button>
        <button @click="reload">Reload</button>
      </div>
    </template>
    <template v-else>
      <p>Saving is paused to protect your work. Check browser storage access and reload.</p>
      <button class="primary" @click="reload">Reload</button>
    </template>
  </div>
  <RouterView v-else :key="viewKey" />
  <UndoMessage />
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
.failed p { max-width: 65ch; }
.status { margin-left: auto; font-size: 13px; color: var(--muted); text-align: right; }
.status.error { color: var(--danger); font-weight: 600; }
@media (max-width: 600px) {
  .app-bar-inner { padding: 8px 14px; gap: 12px; }
  .brand { font-size: 0; gap: 0; }
  .status { font-size: 12px; }
}
@media (max-width: 380px) {
  /* Keeps the status on one line. */
  .app-bar-inner { gap: 10px; }
  nav { gap: 0; }
  nav a { padding-inline: 6px; }
}
@media print {
  .no-print { display: none !important; }
}
</style>
