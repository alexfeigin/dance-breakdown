<script setup lang="ts">
import { computed, watch, watchEffect } from 'vue'
import { useRoute, useRouter, type RouteLocationNormalized } from 'vue-router'
import ConfirmationDialog from './components/ConfirmationDialog.vue'
import AppMessages from './components/AppMessages.vue'
import MissedMessages from './components/MissedMessages.vue'
import { ask, confirmation } from './composables/confirmation'
import { driveSession } from './composables/driveSession'
import { tell, tellWhile } from './composables/messages'
import { downloadText } from './lib/browser'
import { exportBackup } from './lib/breakdown/transfer'
import { discardDamagedPendingSave, pendingSaveRecovery, keptAside, readFailed, saveStatus } from './composables/store'
import { findBreakdown, routeKey, showBreakdown } from './composables/localUrls'
import { state } from './composables/localState'
import { movedToDrive } from './composables/saveToDrive'
import { waitForDrive } from './composables/driveEdits'
import { useUnfinishedWork } from './composables/unfinishedWork'
import { objectKey } from './lib/objectKey'
import { downloadBackup } from './lib/breakdown/downloads'
import { useEventListener } from '@vueuse/core'

const reload = () => location.reload()
function downloadPendingBackup() {
  const data = pendingSaveRecovery.value?.data
  if (!data) return
  downloadBackup('pending-backup', exportBackup(data.breakdowns, data.library, data.folders))
}

async function confirmDiscardPendingSave() {
  if (!await ask({
    title: 'Discard the unreadable Pending Save?',
    message: 'Any edits since the last successful save may be lost.',
    action: 'Discard and reload', destructive: true,
  })) return
  try {
    discardDamagedPendingSave()
    reload()
  } catch {
    tell('The Pending Save is still there, because browser storage is unavailable. Check storage access and retry.', { tone: 'error' })
  }
}

const route = useRoute()
const router = useRouter()
/** The same page, although its address can change, such as when the Breakdown gets a URL from its name. */
function samePage(to: RouteLocationNormalized, from: RouteLocationNormalized) {
  if (to.path === from.path) return true
  if (to.name !== from.name || to.params.screen !== from.params.screen || typeof to.params.id !== 'string' || typeof from.params.id !== 'string') return false
  const breakdown = findBreakdown(from.params.id)
  return !!breakdown && findBreakdown(to.params.id) === breakdown
}
/** What the question is about is gone, such as after its save to Drive. */
const isGone = ({ params: { id } }: RouteLocationNormalized) => typeof id === 'string' && !findBreakdown(id)
// A question keeps the user on its page until it is answered. The Back button is all that could still leave.
router.beforeEach((to, from) => !confirmation.value || samePage(to, from) || isGone(from))
router.afterEach((to, from, failure) => {
  if (!failure && !samePage(to, from)) confirmation.value?.finish(false)
})

/* States that the whole app shares, told wherever the user is. */
tellWhile(() => driveSession.error.value && driveSession.error.value + ' You can still work locally.', () => ({ tone: 'error' }))
tellWhile(() => driveSession.info.value, () => ({}))
tellWhile(() => saveStatus.value === 'error' && !readFailed.value
  ? 'Your latest changes are not saved yet. ' + (keptAside.value ? 'This browser keeps them aside, and the app keeps trying.'
    : 'They are only in this tab, and the app keeps trying. Export a backup if you need to close it.') : '',
() => ({ tone: 'error' }), { lasts: () => saveStatus.value === 'saving' })

watch(() => route.params.id, key => showBreakdown(typeof key === 'string' ? key : undefined), { immediate: true, flush: 'sync' })

const unfinished = useUnfinishedWork()
/*
 * An ordinary click brings an expired connection back, if something on the page or in the background needs Drive.
 * Heard after the button itself, so that one that connects comes first. Typing doesn't, because Google's window could
 * take the keys.
 */
const renew = () => { if (route.params.fileId || waitForDrive() || unfinished.waits()) driveSession.renew() }
useEventListener(window, 'click', renew)
watch(movedToDrive, file => file && router.replace({ name: 'drive', params: { fileId: file.id } }), { flush: 'sync' })

/** The Breakdown in the URL, if any. */
const routeBreakdown = computed(() => {
  const key = route.params.id
  return typeof key === 'string' && state.loaded ? findBreakdown(key) : undefined
})
/*
 * Keep the address bar on the Breakdown's current URL: old uuid links, a Breakdown that was
 * just named, or one whose URL was edited. The page is keyed on the Breakdown itself, so this
 * doesn't reload it (the Video keeps playing).
 */
watchEffect(() => {
  const breakdown = routeBreakdown.value
  if (breakdown && route.params.id !== routeKey(breakdown)) {
    void router.replace({ name: route.name!, params: { ...route.params, id: routeKey(breakdown) }, query: route.query })
  }
})
const viewKey = computed(() => {
  if (route.params.fileId) return `drive:${route.params.fileId}`
  if (routeBreakdown.value) return `local:${objectKey(routeBreakdown.value)}`
  return String(route.params.id ?? route.name)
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
      <MissedMessages class="missed" />
    </div>
  </header>
  <div v-if="!state.loaded" class="page muted">Loading your Breakdowns…</div>
  <div v-else-if="readFailed" class="page failed">
    <h1>Couldn’t read your local data</h1>
    <template v-if="pendingSaveRecovery?.data">
      <p>Saving is paused. Download a backup of your work, then check browser storage space and access, and reload. If reloading doesn’t restore your work, import the backup in another browser.</p>
      <div class="actions">
        <button class="primary" @click="downloadPendingBackup">Download backup</button>
        <button @click="reload">Reload</button>
      </div>
    </template>
    <template v-else-if="pendingSaveRecovery">
      <p>The Pending Save is damaged. Download the raw text for manual recovery. It can’t be imported as a backup.</p>
      <div class="actions">
        <button class="primary" @click="downloadText('pending-save.txt', pendingSaveRecovery.raw ?? '')">Download Pending Save</button>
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
  <AppMessages />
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
/* Above an open menu of the page, and with its own menus above the messages. */
:global(body:has(.menu[open]) .app-bar) { z-index: 62; }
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
.missed { margin-left: auto; }
@media (max-width: 600px) {
  .app-bar-inner { padding: 8px 14px; gap: 12px; }
  .brand { font-size: 0; gap: 0; }
}
@media print {
  .no-print { display: none !important; }
}
</style>
