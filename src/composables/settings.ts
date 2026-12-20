import { reactive, watch } from 'vue'

/** Per-browser UI preferences (not part of breakdown backups). */
const KEY = 'wcs-sequence-planner:settings'

interface Settings {
  /** Capitalise sentences and a lone "i" when leaving a notes field. */
  autoCapitalize: boolean
}

function load(): Settings {
  const defaults: Settings = { autoCapitalize: true }
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return defaults
  }
}

export const settings = reactive<Settings>(load())

watch(settings, value => {
  try {
    localStorage.setItem(KEY, JSON.stringify(value))
  } catch {
    /* storage unavailable: setting lasts for this session */
  }
})
