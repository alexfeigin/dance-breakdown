import { describe, expect, it } from 'vitest'
import { makePattern } from '../seed'
import { addedCount, cut, cutKeyAction, skip, startSession, undo } from '../cutting'

const at = (...times: (number | null)[]) => times.map((timestamp, i) => makePattern({ title: `P${i + 1}`, timestamp }))

describe('cutting an empty breakdown', () => {
  it('adds a blank pattern at each cut and never ends by itself', () => {
    const list = at()
    const { session, seekTo } = startSession(list)
    expect(session.adding).toBe(true)
    expect(seekTo).toBe(0)
    expect(cut(session, list, 1.234)).toBe(true)
    expect(cut(session, list, 5)).toBe(true)
    expect(list.map(p => [p.title, p.timestamp])).toEqual([['', 1.23], ['', 5]])
    expect(session.index).toBe(2)
    expect(addedCount(session)).toBe(2)
  })
  it('undo removes the added pattern and rewinds a little before it', () => {
    const list = at()
    const { session } = startSession(list)
    cut(session, list, 4)
    cut(session, list, 10)
    expect(undo(session, list)).toBe(7)
    expect(list.map(p => p.timestamp)).toEqual([4])
    expect(session.index).toBe(1)
    expect(undo(session, list)).toBe(1)
    expect(list).toHaveLength(0)
    expect(undo(session, list)).toBeNull()
  })
})

describe('cutting existing patterns', () => {
  it('starts at the first untimed pattern and seeks to the one before', () => {
    const { session, seekTo } = startSession(at(2, 8, null, null))
    expect(session).toMatchObject({ index: 2, adding: false })
    expect(seekTo).toBe(8)
  })
  it('starts from the top when every pattern has a time', () => {
    expect(startSession(at(2, 8)).session.index).toBe(0)
  })
  it('sets each time in turn and ends after the last', () => {
    const list = at(null, null)
    const { session } = startSession(list)
    expect(cut(session, list, 1)).toBe(true)
    expect(cut(session, list, 3)).toBe(false)
    expect(list.map(p => p.timestamp)).toEqual([1, 3])
  })
  it('skip keeps the time; undo restores it and does not rewind past the previous start', () => {
    const list = at(1, 2, 9)
    const { session } = startSession(list)
    expect(skip(session, list)).toBe(true)
    cut(session, list, 2.5)
    expect(undo(session, list)).toBe(1)
    expect(list.map(p => p.timestamp)).toEqual([1, 2, 9])
    expect(session.index).toBe(1)
  })
})

describe('cutKeyAction', () => {
  const key = (k: string, extra: Partial<KeyboardEvent> = {}) =>
    cutKeyAction({ key: k, code: k === ' ' ? 'Space' : 'Key', repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...extra })
  it('cuts on almost any key', () => {
    for (const k of ['Enter', 'a', 'Z', '5', 'ArrowDown', '.', 'Delete']) expect(key(k)).toBe('cut')
  })
  it('maps the control keys', () => {
    expect(key('Escape')).toBe('done')
    expect(key('Backspace')).toBe('undo')
    expect(key('ArrowLeft')).toBe('back')
    expect(key('ArrowRight')).toBe('forward')
  })
  it('leaves Space, held keys, shortcuts, modifiers and system keys alone', () => {
    expect(key(' ')).toBeNull()
    expect(key('a', { repeat: true })).toBeNull()
    expect(key('r', { metaKey: true })).toBeNull()
    expect(key('c', { ctrlKey: true })).toBeNull()
    for (const k of ['Shift', 'Tab', 'Meta', 'F5', 'MediaPlayPause', 'AudioVolumeUp', 'Dead']) expect(key(k)).toBeNull()
  })
})
