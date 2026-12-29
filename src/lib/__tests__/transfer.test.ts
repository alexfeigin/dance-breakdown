import { expect, it } from 'vitest'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { exportBackup, exportBreakdown, parseImport } from '../breakdown/transfer'
import { firstBackup } from '../migration/__tests__/oldFormats'

const asFile = (data: unknown) => JSON.parse(JSON.stringify(data))
const file = (breakdowns: unknown[], schemaVersion = 1) => ({ app: 'wcs-sequence-planner', schemaVersion, plans: breakdowns })

it('round-trips a backup and a single Breakdown with fresh IDs', () => {
  const breakdown = makeBreakdown({
    title: 'Lesson', description: 'Review', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'a.mp4' },
    patterns: [makeSegment({ title: 'Whip', timestamp: 3, notes: 'Step', leaders: 'Left', followers: 'Right' })],
  })
  const content = { ...breakdown, updatedAt: expect.any(Number), id: expect.any(String), patterns: [{ ...breakdown.patterns[0], id: expect.any(String) }] }
  const backup = parseImport(asFile(exportBackup([{ ...breakdown, folder: ['Lessons'] }], [{ id: 'l', name: 'Drill' }], [
    { id: 'f', path: ['Lessons'] }, { id: 'g', path: ['Empty'] },
  ])))
  expect(backup.breakdowns).toEqual([{ ...content, folder: ['Lessons'] }])
  expect(backup.library.map(entry => entry.name)).toEqual(['Drill'])
  expect(backup.folders).toEqual([['Lessons'], ['Empty']])
  const single = parseImport(asFile(exportBreakdown(breakdown)))
  expect(single.breakdowns).toEqual([content])
  for (const { breakdowns: [copy] } of [backup, single]) {
    expect(copy.id).not.toBe(breakdown.id)
    expect(copy.patterns[0].id).not.toBe(breakdown.patterns[0].id)
  }
})

it('opens old and incomplete files and rejects junk', () => {
  const first = (data: unknown) => parseImport(data).breakdowns[0]
  expect(first([{ title: 'Starter step', followers: 'x' }]).patterns[0], 'the first format').toMatchObject({ title: 'Starter step', followers: 'x', timestamp: null })
  expect(parseImport(firstBackup()), 'the first release').toMatchObject({
    breakdowns: [{
      title: 'Footwork', description: 'Saved by an early version.', slug: null, song: '', bpm: null, video: { kind: 'local', fileName: 'lesson.mp4' },
      patterns: [{ title: 'Starter step', notes: 'One-foot crawl.', leaders: 'Lead the crawl.', followers: 'Free leg stays active.', timestamp: 6 }],
    }],
    library: [{ id: expect.any(String), name: 'Footwork drill' }], folders: [],
  })
  expect(first(file([{ title: 'Old', patterns: [], video: { kind: 'link', url: 'https://example.com' } }])).video, 'an unknown kind of Video').toBeNull()
  const tempos = ['96', 95.6, 'fast', 5, 1000].map(bpm => first(file([{ title: 'T', bpm, patterns: [] }])).bpm)
  expect(tempos).toEqual([96, 96, null, null, null])
  for (const junk of [{ foo: 1 }, [], [{ notes: 'no title' }], file([{ title: 'x' }])]) expect(() => parseImport(junk)).toThrow()
  expect(() => parseImport(file([], 99))).toThrow(/newer/)
})
