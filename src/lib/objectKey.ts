import { toRaw } from 'vue'

const keys = new WeakMap<object, number>()
let next = 0

/**
 * A render key that follows the object. A Breakdown being edited can get new IDs
 * when its edits move to a conflicting copy, and its player and fields must stay.
 */
export function objectKey(object: object): number {
  const raw = toRaw(object)
  if (!keys.has(raw)) keys.set(raw, next++)
  return keys.get(raw)!
}
