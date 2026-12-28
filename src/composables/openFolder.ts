import { computed, shallowRef } from 'vue'
import { validPath, type FolderPath } from '../lib/breakdown/folders'
import { openFolderKey } from '../lib/storageKeys'
import { existingFolder } from './localFolders'

function load(): FolderPath {
  try {
    const path = JSON.parse(localStorage.getItem(openFolderKey) ?? '[]')
    return validPath(path) ? path : []
  } catch {
    return []
  }
}
const chosen = shallowRef(load())

/** The local folder on screen. It stays open while a Breakdown is shown and after a reload. */
export const openFolder = computed(() => existingFolder(chosen.value))
export function showFolder(path: FolderPath) {
  chosen.value = [...path]
  try {
    localStorage.setItem(openFolderKey, JSON.stringify(path))
  } catch {
    /* storage unavailable: it stays open for this session */
  }
}
