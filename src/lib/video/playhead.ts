import type { ReadonlySegment } from '../breakdown/types'

/**
 * Which Segment the Video is in at `seconds`: the one with the latest start at or before it.
 * Segments without a time are skipped (timestamps need not follow list order).
 * Before the first start, returns the earliest-starting Segment with `upcoming` set.
 * Returns null when no Segment has a time.
 */
export function segmentAt(segments: readonly ReadonlySegment[], seconds: number): { index: number; upcoming: boolean } | null {
  let current = -1
  let earliest = -1
  segments.forEach((p, i) => {
    if (p.timestamp == null) return
    if (p.timestamp <= seconds && (current < 0 || p.timestamp >= segments[current].timestamp!)) current = i
    if (earliest < 0 || p.timestamp < segments[earliest].timestamp!) earliest = i
  })
  if (current >= 0) return { index: current, upcoming: false }
  return earliest >= 0 ? { index: earliest, upcoming: true } : null
}

/** The next start time after `seconds`, or null when none is later. */
export function nextStartAfter(segments: readonly ReadonlySegment[], seconds: number): number | null {
  const later = segments.map(p => p.timestamp).filter((t): t is number => t != null && t > seconds)
  return later.length ? Math.min(...later) : null
}
