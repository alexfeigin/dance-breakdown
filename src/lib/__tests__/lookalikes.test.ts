import { expect, it } from 'vitest'
import { tellApart, type Tile } from '../breakdown/lookalikes'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import type { Breakdown, Segment } from '../breakdown/types'

const segments = (...changes: Array<Partial<Segment>>) => ['Sugar push', 'Whip'].map((title, i) => makeSegment({ title, ...changes[i] }))
const tile = (id: string, fields: Partial<Breakdown> = {}, fileName = 'Lesson.breakdown'): Tile =>
  ({ id, fileName, breakdown: { ...makeBreakdown({ title: 'Lesson', patterns: segments() }), createdAt: 1, ...fields } })
const lines = (...tiles: Tile[]) => Object.fromEntries(tellApart(tiles))

it('names what differs between tiles that look the same, or numbers them', () => {
  expect(lines(tile('a'), tile('b', { song: 'A song' }), tile('c', {}, 'Tuesday.breakdown'))).toEqual({})
  expect(lines(tile('a', { patterns: segments({ timestamp: 0 }) }), tile('b'))).toEqual({ a: '1 Cut', b: 'No Cuts' })
  expect(lines(tile('a', { patterns: segments({ notes: 'x' }, { leaders: 'y' }) }), tile('b')))
    .toEqual({ a: 'Notes on 2 Segments', b: 'No notes' })
  // The rest is numbered by age, whatever the order of the list or the last edit.
  const [older, newer] = [tile('z', { createdAt: 1, updatedAt: 9 }), tile('a', { createdAt: 2, updatedAt: 3 })]
  expect(lines(newer, older)).toEqual({ z: '1 of 2 alike', a: '2 of 2 alike' })
  expect(lines(tile('a'), tile('b', { createdAt: 2 }), tile('c', { patterns: segments({ timestamp: 1 }) })))
    .toEqual({ a: 'No Cuts · 1 of 2 alike', b: 'No Cuts · 2 of 2 alike', c: '1 Cut' })
  // What a tile cuts off or doesn't show makes no difference on screen.
  const long = 'The same long beginning of a description, then '
  expect(lines(tile('a', { description: long + 'x' }), tile('b', { description: long + 'y' }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
  expect(lines(tile('a'), tile('b', { patterns: segments({ title: 'Sugar  push ' }) }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
  // Without a title a tile shows its file name, and a Segment says that it is untitled.
  expect(lines(tile('a', { title: '' }), tile('b', { title: '   ' }), tile('c', { title: 'Lesson.breakdown' })))
    .toEqual({ a: '1 of 3 alike', b: '2 of 3 alike', c: '3 of 3 alike' })
  const [blank, spaces, named] = ['', '   ', 'Untitled Segment'].map(title => ({ patterns: segments({ title }) }))
  expect(lines(tile('a', blank), tile('b', spaces), tile('c', named))).toEqual({ a: '1 of 3 alike', b: '2 of 3 alike', c: '3 of 3 alike' })
})
