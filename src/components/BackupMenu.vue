<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faDownload, faTrashCan, faUpload } from '@fortawesome/free-solid-svg-icons'
import { ask } from '../composables/confirmation'
import { driveSession } from '../composables/driveSession'
import { showFolder } from '../composables/openFolder'
import { releaseLocalVideos } from '../composables/localVideos'
import { tell } from '../composables/messages'
import { applyImport } from '../composables/localBreakdowns'
import { forBackup, wipeAllData } from '../composables/store'
import { state } from '../composables/localState'
import { downloadBackup } from '../lib/breakdown/downloads'
import { exportBackup, parseImport } from '../lib/breakdown/transfer'
import { explain } from '../lib/userFacingError'
import { count } from '../lib/wording'
import DropMenu from './DropMenu.vue'

/** What this browser keeps, as a whole: export, import and reset it. */
function exportAll() {
  const stamp = new Date().toISOString().slice(0, 10)
  downloadBackup(`dance-breakdown-backup-${stamp}`, exportBackup(forBackup(), state.library, state.folders))
}
async function resetEverything() {
  const ok = await ask({
    title: 'Reset local data?',
    message: 'This deletes all Local Breakdowns, their folders, the Trash, the Move Library and settings in this browser. Google Drive files stay in Drive. Export a backup first. This can’t be undone.',
    action: 'Reset local data', destructive: true,
  })
  if (!ok) return
  try {
    await wipeAllData()
    // Local copies can hold cached Drive bytes. Free them so Disconnect clears those too.
    await releaseLocalVideos()
    await driveSession.disconnect()
    location.reload()
  } catch {
    tell('Local data was not reset. Export a backup and check browser storage before retrying.', { tone: 'error' })
  }
}
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const result = applyImport(parseImport(JSON.parse(await file.text())))
    // What was imported may be in any folder.
    showFolder([])
    const parts = [`${count(result.breakdowns, 'Breakdown')}`]
    if (result.library) parts.push(`${count(result.library, 'move')} for the Move Library`)
    tell('Imported ' + parts.join(' and '))
  } catch (error) {
    tell('Nothing was imported from “' + file.name + '”. ' + (error instanceof SyntaxError ? 'That file isn’t valid JSON.' : explain(error) ?? 'The file couldn’t be read.'), { tone: 'error' })
  }
}
</script>

<template>
  <DropMenu label="Backup" align="right">
    <label class="btn">
      <FontAwesomeIcon :icon="faUpload" fixed-width /> Import a Breakdown or backup (.json)…
      <input class="visually-hidden" type="file" accept="application/json,.json" @change="importFile" />
    </label>
    <button type="button" :disabled="!state.breakdowns.length && !state.folders.length" @click="exportAll"><FontAwesomeIcon :icon="faDownload" fixed-width /> Export everything (.json)</button>
    <p class="menu-note">Backups include Local Breakdowns, their folders and the Move Library. Drive files stay in Drive.</p>
    <div class="menu-divider" />
    <button type="button" class="danger" @click="resetEverything">
      <FontAwesomeIcon :icon="faTrashCan" fixed-width /> Reset local data
    </button>
  </DropMenu>
</template>
