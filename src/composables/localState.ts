import { reactive } from 'vue'
import type { LocalData } from '../lib/local/localRecords'

interface State extends LocalData {
  loaded: boolean
}

/** What this browser holds, as on screen. Change it in place: `store.ts` saves it, and puts what other tabs stored into it. */
export const state = reactive<State>({ loaded: false, breakdowns: [], library: [], folders: [] })
