import { expect, it } from 'vitest'
import { fileSlug, formatBreakdown } from '../markdown'
import { makeBreakdown, makePattern } from '../seed'
import { partRange, splitIntoParts } from '../splitParts'

it('writes every field of a Breakdown as Markdown, in order', () => {
  const breakdown = makeBreakdown({
    title: 'Footwork!', song: 'Lucy – Allan Rayman', bpm: 89, description: 'Intermediate',
    video: { kind: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
    patterns: [
      makePattern({ title: 'Inside turn', timestamp: 75, notes: 'Delayed 1.\n- already bulleted\n\n  Finish back-to-back.  ', leaders: 'Prep early', followers: 'Wait' }),
      makePattern({ title: '  ' }),
    ],
  })
  expect(formatBreakdown(breakdown)).toBe([
    '# Footwork!',
    'Song: Lucy – Allan Rayman (89 BPM)',
    'Intermediate',
    'Video: https://youtu.be/dQw4w9WgXcQ',
    '### 1. Inside turn (1:15)',
    '- Delayed 1.\n- already bulleted\n- Finish back-to-back.',
    '**Leaders:**\nPrep early',
    '**Followers:**\nWait',
    '### 2. Untitled pattern',
  ].join('\n\n'))
  expect([fileSlug('Footwork!'), fileSlug('***')]).toEqual(['footwork', 'breakdown'])
})

it('splits a long handout between patterns without leaving any out', () => {
  const split = (itemHeights: number[]) => splitIntoParts({ itemHeights, headerHeight: 30, continuedHeaderHeight: 10, maxHeight: 100 })
  expect(split([20, 20, 20])).toEqual([[0, 1, 2]])
  // The first part has the big header: 30 + 30 + 30, and a third item would make 120.
  expect(split([30, 30, 30, 30, 30])).toEqual([[0, 1], [2, 3, 4]])
  expect(split([20, 150, 20]), 'an item that fits no part').toEqual([[0], [1], [2]])
  expect(split([])).toEqual([[]])
  expect([[0, 1, 2, 3], [4], []].map(partRange)).toEqual(['patterns 1–4', 'pattern 5', 'title only'])
})
