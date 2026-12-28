import { expect, it } from 'vitest'
import { matchesSearch } from '../breakdown/breakdownSearch'
import { makeBreakdown, makeSegment } from '../breakdown/seed'

it('finds a word in any part of a Breakdown, or in the name of one that is not loaded', () => {
  const breakdown = makeBreakdown({ title: 'Lesson', description: 'For Monday', song: 'Blue', patterns: [makeSegment({ title: 'Sugar push' })] })
  const found = (search: string, preview?: typeof breakdown) => matchesSearch(search, preview, 'File.breakdown')
  for (const search of ['lesson', ' MONDAY ', 'blue', 'sugar', 'file', '']) expect(found(search, breakdown), search).toBe(true)
  expect(found('whip', breakdown)).toBe(false)
  expect([found('file'), found('sugar')]).toEqual([true, false])
})
