import { shallowRef } from 'vue'

/**
 * Others may see a Breakdown that was just created, although the user didn't agree to that. Its page and
 * the library show this to that account, because Drive can answer while the user is on the way out.
 */
export const createNotice = shallowRef<{ account: string; fileId: string; text: string }>()
