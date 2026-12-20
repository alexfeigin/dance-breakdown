import type { Pattern } from './types'

/**
 * Which pattern the video is in at `seconds`: the one with the latest start at or before it.
 * Patterns without a time are skipped (timestamps need not follow list order).
 * Before the first start, returns the earliest-starting pattern with `upcoming` set.
 * Returns null when no pattern has a time.
 */
export function patternAt(patterns: Pattern[], seconds: number): { index: number; upcoming: boolean } | null {
  let current = -1
  let earliest = -1
  patterns.forEach((p, i) => {
    if (p.timestamp == null) return
    if (p.timestamp <= seconds && (current < 0 || p.timestamp >= patterns[current].timestamp!)) current = i
    if (earliest < 0 || p.timestamp < patterns[earliest].timestamp!) earliest = i
  })
  if (current >= 0) return { index: current, upcoming: false }
  return earliest >= 0 ? { index: earliest, upcoming: true } : null
}

/** The next start time after `seconds`, or null when none is later. */
export function nextStartAfter(patterns: Pattern[], seconds: number): number | null {
  const later = patterns.map(p => p.timestamp).filter((t): t is number => t != null && t > seconds)
  return later.length ? Math.min(...later) : null
}
