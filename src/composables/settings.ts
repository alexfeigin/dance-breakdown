import { settingsKey } from '../lib/storageKeys'
import { validPath } from '../lib/folders'
import { reactive, watch } from 'vue'

/** Per-browser UI preferences (not part of breakdown backups). */
interface Settings {
  /** Capitalise sentences and a lone "i" when leaving a notes field. */
  autoCapitalize: boolean
  /** The local folder that was open last. */
  folder: string[]
}

function load(): Settings {
  const defaults: Settings = { autoCapitalize: true, folder: [] }
  try {
    const saved = { ...defaults, ...JSON.parse(localStorage.getItem(settingsKey) ?? '{}') }
    return validPath(saved.folder) ? saved : { ...saved, folder: [] }
  } catch {
    return defaults
  }
}

export const settings = reactive<Settings>(load())

watch(settings, value => {
  try {
    localStorage.setItem(settingsKey, JSON.stringify(value))
  } catch {
    /* storage unavailable: setting lasts for this session */
  }
})
