import { settingsKey } from '../lib/storageKeys'
import { reactive, watch } from 'vue'

/** Per-browser UI preferences (not part of breakdown backups). */
interface Settings {
  /** Capitalise sentences and a lone "i" when leaving a notes field. */
  autoCapitalize: boolean
}

function load(): Settings {
  const defaults: Settings = { autoCapitalize: true }
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(settingsKey) ?? '{}') }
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
