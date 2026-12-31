/*
 * What version stored data has, and the same content as the current version (ADR 0004). Nothing here reads or writes
 * storage. Whoever owns the data decides what to do with the answer, within its own transaction, lock and rights.
 */

export type Fields = Record<string, unknown>
export const isObject = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)

/** One kind of stored data, whose format changes as a whole. */
export interface Schema {
  /** The field that has its version. */
  marker: string
  /** The first version that says exactly which format it is. */
  first: number
  /** Markers that were written before then, and didn't say it. Data with one of them, or with none, goes through `intake`. */
  before?: number[]
  /** Data from before then as the `first` version. The only place that may tell formats apart by their shape. Undefined if it isn't sure. Without it, such data isn't read. */
  intake?(input: unknown): unknown
  /** From each version to the next, beginning with `first`. Undefined if the data isn't what its version says. */
  steps: Array<(value: unknown) => unknown>
}

export type Examined<T> =
  /** The very object that was passed in. Nothing has to be written. */
  | { state: 'current'; value: T }
  /** `value` is the upgraded content with its new marker, and what was passed in is unchanged. `from` is undefined without a marker. */
  | { state: 'older'; from?: number; to: number; value: T }
  /** Written by a later version of the app. */
  | { state: 'newer'; version: number }
  /** It has a version that the app knows, and doesn't fit it. */
  | { state: 'damaged'; version: number }
  /** No marker that can be trusted, and no format that is known. */
  | { state: 'unrecognized' }

export const currentVersion = ({ first, steps }: Schema) => first + steps.length

/** `valid` is the owner's own check of the current format. */
export function examine<T>(schema: Schema, input: unknown, valid: (value: unknown) => value is T): Examined<T> {
  const { marker, first, before = [], steps } = schema
  const to = currentVersion(schema)
  const version = isObject(input) ? input[marker] : undefined
  if (version !== undefined && !Number.isInteger(version)) return { state: 'unrecognized' }
  const from = version as number | undefined
  if (from !== undefined && from > to) return { state: 'newer', version: from }
  if (from === to) return valid(input) ? { state: 'current', value: input } : { state: 'damaged', version: from }
  const explicit = from !== undefined && from >= first
  if (from !== undefined && !explicit && !before.includes(from)) return { state: 'unrecognized' }
  const value = steps.slice(explicit ? from - first : 0)
    .reduce((value, step) => value === undefined ? undefined : step(value), explicit ? input : schema.intake?.(input))
  const upgraded = isObject(value) ? { ...value, [marker]: to } : undefined
  if (valid(upgraded)) return { state: 'older', from, to, value: upgraded }
  return explicit ? { state: 'damaged', version: from } : { state: 'unrecognized' }
}

/** For an owner that treats everything it can't use alike: the current content, the very object if it already was, or undefined. */
export function upgraded<T>(schema: Schema, input: unknown, valid: (value: unknown) => value is T): T | undefined {
  const examined = examine(schema, input, valid)
  return 'value' in examined ? examined.value : undefined
}
