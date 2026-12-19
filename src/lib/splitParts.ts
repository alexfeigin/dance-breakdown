/**
 * Group consecutive items into parts no taller than `maxHeight`, never
 * splitting an item. The first part carries the full header; later parts a
 * shorter "continued" header. An item taller than a whole part gets a part of
 * its own.
 */
export function splitIntoParts(opts: {
  itemHeights: number[]
  headerHeight: number
  continuedHeaderHeight: number
  maxHeight: number
}): number[][] {
  const { itemHeights, headerHeight, continuedHeaderHeight, maxHeight } = opts
  const parts: number[][] = []
  let current: number[] = []
  let used = headerHeight
  itemHeights.forEach((height, index) => {
    if (current.length && used + height > maxHeight) {
      parts.push(current)
      current = []
      used = continuedHeaderHeight
    }
    current.push(index)
    used += height
  })
  if (current.length || !parts.length) parts.push(current)
  return parts
}

/** "patterns 1–4", "pattern 5" */
export function partRange(indices: number[]): string {
  if (!indices.length) return 'title only'
  const first = indices[0] + 1
  const last = indices[indices.length - 1] + 1
  return first === last ? `pattern ${first}` : `patterns ${first}–${last}`
}
