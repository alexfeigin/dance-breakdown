import { toRaw } from 'vue'

const keys = new WeakMap<object, number>()
let next = 0

/**
 * A render key that follows the object, whatever happens to its ID: the player and the
 * fields of a Breakdown stay for as long as the object does.
 */
export function objectKey(object: object): number {
  const raw = toRaw(object)
  if (!keys.has(raw)) keys.set(raw, next++)
  return keys.get(raw)!
}
