import { shallowRef } from 'vue'

/**
 * What the user must know about a **Create** in Google Drive that didn't end in the editor. Kept
 * outside the library, because Drive can answer after the user left it. The library shows it to that account.
 */
export const createNotice = shallowRef<{ account: string; text: string }>()
