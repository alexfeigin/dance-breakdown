import { describe, expect, it } from 'vitest'
import { makePattern } from '../seed'
import { nextStartAfter, patternAt } from '../playhead'

const at = (...times: (number | null)[]) => times.map(timestamp => makePattern({ title: '', timestamp }))

describe('patternAt', () => {
  const list = at(5, 10, 20)
  it('picks the pattern whose start was passed last', () => {
    expect(patternAt(list, 12)).toEqual({ index: 1, upcoming: false })
    expect(patternAt(list, 10)).toEqual({ index: 1, upcoming: false })
    expect(patternAt(list, 99)).toEqual({ index: 2, upcoming: false })
  })
  it('marks the first pattern as upcoming before it starts', () => {
    expect(patternAt(list, 2)).toEqual({ index: 0, upcoming: true })
  })
  it('skips untimed patterns and copes with out-of-order times', () => {
    const mixed = at(null, 20, 5, null, 10)
    expect(patternAt(mixed, 7)).toEqual({ index: 2, upcoming: false })
    expect(patternAt(mixed, 15)).toEqual({ index: 4, upcoming: false })
    expect(patternAt(mixed, 1)).toEqual({ index: 2, upcoming: true })
  })
  it('returns null when nothing is timed', () => {
    expect(patternAt(at(null, null), 3)).toBeNull()
    expect(patternAt([], 3)).toBeNull()
  })
})

describe('nextStartAfter', () => {
  it('finds the closest later start', () => {
    expect(nextStartAfter(at(20, null, 5, 10), 6)).toBe(10)
    expect(nextStartAfter(at(5, 10), 10)).toBeNull()
  })
})
