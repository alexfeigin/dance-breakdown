import { expect, it } from 'vitest'
import { tellApart, type Tile } from '../lookalikes'
import { makeBreakdown, makePattern } from '../seed'
import type { Breakdown, Pattern } from '../types'

const patterns = (...changes: Array<Partial<Pattern>>) => ['Sugar push', 'Whip'].map((title, i) => makePattern({ title, ...changes[i] }))
const tile = (id: string, fields: Partial<Breakdown> = {}, fileName = 'Lesson.breakdown'): Tile =>
  ({ id, fileName, breakdown: { ...makeBreakdown({ title: 'Lesson', patterns: patterns() }), createdAt: 1, ...fields } })
const lines = (...tiles: Tile[]) => Object.fromEntries(tellApart(tiles))

it('names what differs between tiles that look the same, or numbers them', () => {
  expect(lines(tile('a'), tile('b', { song: 'A song' }), tile('c', {}, 'Tuesday.breakdown'))).toEqual({})
  expect(lines(tile('a', { patterns: patterns({ timestamp: 0 }) }), tile('b'))).toEqual({ a: '1 Cut', b: 'No Cuts' })
  expect(lines(tile('a', { patterns: patterns({ notes: 'x' }, { leaders: 'y' }) }), tile('b')))
    .toEqual({ a: 'Notes on 2 patterns', b: 'No notes' })
  // The rest is numbered by age, whatever the order of the list or the last edit.
  const [older, newer] = [tile('z', { createdAt: 1, updatedAt: 9 }), tile('a', { createdAt: 2, updatedAt: 3 })]
  expect(lines(newer, older)).toEqual({ z: '1 of 2 alike', a: '2 of 2 alike' })
  expect(lines(tile('a'), tile('b', { createdAt: 2 }), tile('c', { patterns: patterns({ timestamp: 1 }) })))
    .toEqual({ a: 'No Cuts · 1 of 2 alike', b: 'No Cuts · 2 of 2 alike', c: '1 Cut' })
  // What a tile cuts off or doesn't show makes no difference on screen.
  const long = 'The same long beginning of a description, then '
  expect(lines(tile('a', { description: long + 'x' }), tile('b', { description: long + 'y' }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
  expect(lines(tile('a'), tile('b', { patterns: patterns({ title: 'Sugar  push ' }) }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
})
