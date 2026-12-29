import type { CutSegment, ReadonlySegment } from '../breakdown/types'
import { makeSegment } from '../breakdown/seed'
import { roundTime } from './time'

/*
 * Cutting times: play the Video and cut as each Segment starts.
 * With Segments already in the Breakdown, each Cut sets the next one's start and the session ends
 * after the last. On an empty Breakdown ("adding"), each Cut appends a blank Segment starting
 * there, until the user is done.
 */

interface CutStep {
  index: number
  previous: number | null
  added: boolean
}

export interface CutSession {
  /** The Segment whose start the next Cut sets (in adding mode: the one the next Cut adds). */
  index: number
  adding: boolean
  undo: CutStep[]
}

/** A new session, picking up where timing left off: the first Segment without a time, else the top. */
export function startSession(list: readonly ReadonlySegment[]): { session: CutSession; seekTo: number } {
  const firstUntimed = list.findIndex(p => p.timestamp == null)
  const index = firstUntimed > 0 ? firstUntimed : 0
  return {
    session: { index, adding: !list.length, undo: [] },
    seekTo: index > 0 ? list[index - 1].timestamp ?? 0 : 0,
  }
}

/** Cut at `time`. Returns false when that was the last Segment and the session is over. */
export function cut(session: CutSession, list: CutSegment[], time: number): boolean {
  if (session.adding) {
    list.push(makeSegment({ title: '', timestamp: roundTime(time) }))
    session.undo.push({ index: list.length - 1, previous: null, added: true })
    session.index = list.length
    return true
  }
  const segment = list[session.index]
  session.undo.push({ index: session.index, previous: segment.timestamp, added: false })
  segment.timestamp = roundTime(time)
  return ++session.index < list.length
}

/** Keep this Segment's time and move on. Returns false when the session is over. */
export function skip(session: CutSession, list: readonly ReadonlySegment[]): boolean {
  if (session.adding) return true
  session.undo.push({ index: session.index, previous: list[session.index].timestamp, added: false })
  return ++session.index < list.length
}

/**
 * Take back the last Cut or skip. Returns where to rewind the Video to catch it again (a few
 * seconds before it, but not past the previous Segment's start), or null if there was nothing to undo.
 */
export function undo(session: CutSession, list: CutSegment[]): number | null {
  const step = session.undo.pop()
  const segment = step && list[step.index]
  if (!step || !segment) return null
  const marked = segment.timestamp
  if (step.added) list.splice(step.index, 1)
  else segment.timestamp = step.previous
  session.index = step.index
  const floor = step.index > 0 ? list[step.index - 1].timestamp ?? 0 : 0
  return marked == null ? floor : Math.max(floor, marked - 3)
}

/** Segments this session added (adding mode only). */
export const addedCount = (session: CutSession): number => session.undo.filter(s => s.added).length

export type CutKeyAction = 'cut' | 'undo' | 'done' | 'back' | 'forward'

/** Keys that never cut: modifiers, focus moves, function keys, and media or system keys. */
const IGNORED = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS', 'AltGraph', 'ContextMenu', 'PrintScreen', 'Pause', 'Insert', 'Dead', 'Unidentified', 'Process', 'Compose'])

/**
 * What a key press does on the cut screen. Almost any key cuts, so there is nothing to aim for while
 * watching the Video. Space is left to the player (play/pause); held keys and shortcuts with
 * Ctrl, Cmd or Alt do nothing.
 */
export function cutKeyAction(event: Pick<KeyboardEvent, 'key' | 'code' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey'>): CutKeyAction | null {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return null
  if (event.code === 'Space' || event.key === ' ') return null
  switch (event.key) {
    case 'Escape':
      return 'done'
    case 'Backspace':
      return 'undo'
    case 'ArrowLeft':
      return 'back'
    case 'ArrowRight':
      return 'forward'
  }
  if (IGNORED.has(event.key) || /^F\d+$/.test(event.key) || /^(Media|Audio|Launch|Browser|Volume)/.test(event.key)) return null
  return 'cut'
}
