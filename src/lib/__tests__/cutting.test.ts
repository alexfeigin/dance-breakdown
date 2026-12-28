import { describe, expect, it } from 'vitest'
import { makeSegment } from '../breakdown/seed'
import { addedCount, cut, cutKeyAction, skip, startSession, undo } from '../video/cutting'

const at = (...times: (number | null)[]) => times.map((timestamp, i) => makeSegment({ title: `P${i + 1}`, timestamp }))

describe('cutting an empty breakdown', () => {
  it('adds a blank Segment at each Cut and never ends by itself', () => {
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
  it('undo removes the added Segment and rewinds a little before it', () => {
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

describe('cutting existing Segments', () => {
  it('starts at the first untimed Segment and seeks to the one before', () => {
    const { session, seekTo } = startSession(at(2, 8, null, null))
    expect(session).toMatchObject({ index: 2, adding: false })
    expect(seekTo).toBe(8)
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
    expect(session.index).toBe(1)
    expect(undo(session, list)).toBe(0)
    expect(session.index).toBe(0)
    expect(list.map(p => p.timestamp)).toEqual([1, 2, 9])
  })
})

it('cuts on almost any key, but not on control keys, shortcuts or held keys', () => {
  const press = (key: string, held: Partial<KeyboardEvent> = {}) =>
    cutKeyAction({ key, code: key === ' ' ? 'Space' : 'Key', repeat: false, ctrlKey: false, metaKey: false, altKey: false, ...held })
  for (const key of ['Enter', 'a', 'Z', '5', 'ArrowDown', '.', 'Delete']) expect(press(key), key).toBe('cut')
  expect(['Escape', 'Backspace', 'ArrowLeft', 'ArrowRight'].map(key => press(key))).toEqual(['done', 'undo', 'back', 'forward'])
  for (const key of [' ', 'Shift', 'Tab', 'Meta', 'F5', 'MediaPlayPause', 'AudioVolumeUp', 'Dead']) expect(press(key), key).toBeNull()
  for (const held of [{ repeat: true }, { metaKey: true }, { ctrlKey: true }]) expect(press('a', held)).toBeNull()
})
