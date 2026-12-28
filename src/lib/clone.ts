import { toRaw } from 'vue'

/**
 * A copy that shares nothing with the original, for what is plain data, such as a Breakdown. The original can be
 * reactive, which `structuredClone` and IndexedDB refuse.
 */
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(toRaw(value)))
