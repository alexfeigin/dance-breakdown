import { computed } from 'vue'
import type { FolderPath } from '../lib/folders'
import { settings } from './settings'
import { existingFolder } from './store'

/** The local folder on screen. It stays open while a Breakdown is shown and after a reload. */
export const openFolder = computed(() => existingFolder(settings.folder))
export function showFolder(path: FolderPath) {
  settings.folder = [...path]
}
