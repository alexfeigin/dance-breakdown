import { expect, it } from 'vitest'
import { matchesSearch } from '../breakdownSearch'
import { makeBreakdown, makePattern } from '../seed'

const plan = makeBreakdown({ title: 'Lesson', description: 'For Monday', song: 'Blue', patterns: [makePattern({ title: 'Sugar push' })] })

it.each(['lesson', ' MONDAY ', 'blue', 'sugar', 'file', ''])('finds “%s” in a loaded Breakdown', search => {
  expect(matchesSearch(search, plan, 'File.breakdown')).toBe(true)
})
it('uses only the name of a file that has no preview', () => {
  expect(matchesSearch('file', null, 'File.breakdown')).toBe(true)
  expect(matchesSearch('sugar', undefined, 'File.breakdown')).toBe(false)
})
