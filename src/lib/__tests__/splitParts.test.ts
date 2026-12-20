import { describe, expect, it } from 'vitest'
import { partRange, splitIntoParts } from '../splitParts'

const split = (itemHeights: number[], maxHeight = 100) =>
  splitIntoParts({ itemHeights, headerHeight: 30, continuedHeaderHeight: 10, maxHeight })

describe('splitIntoParts', () => {
  it('keeps a short breakdown in one part', () => {
    expect(split([20, 20, 20])).toEqual([[0, 1, 2]])
  })
  it('splits at item boundaries, first part has the big header', () => {
    // part 1: 30 + 30 + 30 = 90 (next 30 would be 120); part 2: 10 + 30 + 30 + 30 = 100
    expect(split([30, 30, 30, 30, 30])).toEqual([[0, 1], [2, 3, 4]])
  })
  it('gives an oversized item its own part', () => {
    expect(split([20, 150, 20])).toEqual([[0], [1], [2]])
  })
  it('handles an empty breakdown', () => {
    expect(split([])).toEqual([[]])
  })
  it('labels ranges', () => {
    expect(partRange([0, 1, 2, 3])).toBe('patterns 1–4')
    expect(partRange([4])).toBe('pattern 5')
    expect(partRange([])).toBe('title only')
  })
})
