import { describe, expect, it } from 'vitest'
import { tellApart, type Tile } from '../lookalikes'
import { makeBreakdown, makePattern } from '../seed'
import type { Breakdown, Pattern } from '../types'

const patterns = (...changes: Array<Partial<Pattern>>) => ['Sugar push', 'Whip'].map((title, i) => makePattern({ title, ...changes[i] }))
const tile = (id: string, fields: Partial<Breakdown> = {}, fileName = 'Lesson.breakdown'): Tile =>
  ({ id, fileName, breakdown: { ...makeBreakdown({ title: 'Lesson', patterns: patterns() }), createdAt: 1, ...fields } })
const lines = (...tiles: Tile[]) => Object.fromEntries(tellApart(tiles))

describe('telling apart tiles that look the same', () => {
  it.each<[string, Tile]>([
    ['title', tile('b', { title: 'Other' })],
    ['Patterns', tile('b', { patterns: patterns({ title: 'Free spin' }) })],
    ['song', tile('b', { song: 'A song' })],
    ['file name', tile('b', {}, 'Tuesday.breakdown')],
  ])('adds nothing when the %s already differs', (_, other) => {
    expect(lines(tile('a'), other)).toEqual({})
  })

  it('names the Cuts or the notes, whichever differ', () => {
    expect(lines(tile('a', { patterns: patterns({ timestamp: 0 }) }), tile('b'))).toEqual({ a: '1 Cut', b: 'No Cuts' })
    expect(lines(tile('a', { patterns: patterns({ notes: 'x' }, { leaders: 'y' }) }), tile('b'))).toEqual({ a: 'Notes on 2 patterns', b: 'No notes' })
  })

  it('numbers the rest by age, whatever the order of the list or the last edit', () => {
    const [first, second] = [tile('z', { createdAt: 1, updatedAt: 9 }), tile('a', { createdAt: 2, updatedAt: 3 })]
    const expected = { z: '1 of 2 alike', a: '2 of 2 alike' }
    expect(lines(first, second)).toEqual(expected)
    expect(lines(second, first)).toEqual(expected)
    expect(lines(tile('b'), tile('a'))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
  })

  it('numbers only those that the details leave alike, and never repeats a line', () => {
    const result = lines(tile('a'), tile('b', { createdAt: 2 }), tile('c', { patterns: patterns({ timestamp: 1 }) }))
    expect(result).toEqual({ a: 'No Cuts · 1 of 2 alike', b: 'No Cuts · 2 of 2 alike', c: '1 Cut' })
  })

  it('covers differences that a tile cuts off', () => {
    const many = (last: string) => ['1', '2', '3', '4', last].map(title => makePattern({ title }))
    expect(lines(tile('a', { patterns: many('5') }), tile('b', { patterns: many('6') }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
    const long = 'The same long beginning of a description, then '
    expect(lines(tile('a', { description: long + 'x' }), tile('b', { description: long + 'y' }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
    const song = 'A very long song title by a very long artist name, '
    expect(lines(tile('a', { song: song + 'live', bpm: 110 }), tile('b', { song: song + 'studio', bpm: 110 }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
  })

  it('covers differences in spaces, which a tile doesn’t show', () => {
    expect(lines(tile('a'), tile('b', { patterns: patterns({ title: 'Sugar  push ' }), description: '\n' }))).toEqual({ a: '1 of 2 alike', b: '2 of 2 alike' })
  })
})
