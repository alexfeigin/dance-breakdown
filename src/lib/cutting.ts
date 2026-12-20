import type { Pattern } from './types'
import { makePattern } from './seed'
import { roundTime } from './time'

/*
 * Cutting times: play the video and cut as each pattern starts.
 * With patterns already in the breakdown, each cut sets the next one's start and the session ends
 * after the last. On an empty breakdown ("adding"), each cut appends a blank pattern starting
 * there, until the user is done.
 */

interface CutStep {
  index: number
  previous: number | null
  added: boolean
}

export interface CutSession {
  /** The pattern whose start the next cut sets (in adding mode: the one the next cut adds). */
  index: number
  adding: boolean
  undo: CutStep[]
}

/** A new session, picking up where timing left off: the first pattern without a time, else the top. */
export function startSession(list: Pattern[]): { session: CutSession; seekTo: number } {
  const firstUntimed = list.findIndex(p => p.timestamp == null)
  const index = firstUntimed > 0 ? firstUntimed : 0
  return {
    session: { index, adding: !list.length, undo: [] },
    seekTo: index > 0 ? list[index - 1].timestamp ?? 0 : 0,
  }
}

/** Cut at `time`. Returns false when that was the last pattern and the session is over. */
export function cut(session: CutSession, list: Pattern[], time: number): boolean {
  if (session.adding) {
    list.push(makePattern({ title: '', timestamp: roundTime(time) }))
    session.undo.push({ index: list.length - 1, previous: null, added: true })
    session.index = list.length
    return true
  }
  const pattern = list[session.index]
  session.undo.push({ index: session.index, previous: pattern.timestamp, added: false })
  pattern.timestamp = roundTime(time)
  return ++session.index < list.length
}

/** Keep this pattern's time and move on. Returns false when the session is over. */
export function skip(session: CutSession, list: Pattern[]): boolean {
  if (session.adding) return true
  session.undo.push({ index: session.index, previous: list[session.index].timestamp, added: false })
  return ++session.index < list.length
}

/**
 * Take back the last cut or skip. Returns where to rewind the video to catch it again (a few
 * seconds before it, but not past the previous pattern's start), or null if there was nothing to undo.
 */
export function undo(session: CutSession, list: Pattern[]): number | null {
  const step = session.undo.pop()
  const pattern = step && list[step.index]
  if (!step || !pattern) return null
  const marked = pattern.timestamp
  if (step.added) list.splice(step.index, 1)
  else pattern.timestamp = step.previous
  session.index = step.index
  const floor = step.index > 0 ? list[step.index - 1].timestamp ?? 0 : 0
  return marked == null ? floor : Math.max(floor, marked - 3)
}

/** Patterns this session added (adding mode only). */
export const addedCount = (session: CutSession): number => session.undo.filter(s => s.added).length

export type CutKeyAction = 'cut' | 'undo' | 'done' | 'back' | 'forward'

/** Keys that never cut: modifiers, focus moves, function keys, and media or system keys. */
const IGNORED = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'OS', 'AltGraph', 'ContextMenu', 'PrintScreen', 'Pause', 'Insert', 'Dead', 'Unidentified', 'Process', 'Compose'])

/**
 * What a key press does on the cut screen. Almost any key cuts, so there is nothing to aim for while
 * watching the video. Space is left to the player (play/pause); held keys and shortcuts with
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
