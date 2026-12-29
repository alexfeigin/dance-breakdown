import { expect, it } from 'vitest'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { exportBackup, exportBreakdown, parseImport } from '../breakdown/transfer'
import { firstBackup, recordsBackup } from '../migration/__tests__/oldFormats'

const asFile = (data: unknown) => JSON.parse(JSON.stringify(data))
const file = (breakdowns: unknown[], schemaVersion = 1) => ({ app: 'wcs-sequence-planner', schemaVersion, plans: breakdowns })

it('round-trips a backup and a single Breakdown with fresh IDs', () => {
  const breakdown = makeBreakdown({
    title: 'Lesson', description: 'Review', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'a.mp4' },
    patterns: [makeSegment({ title: 'Whip', timestamp: 3, notes: 'Step', leaders: 'Left', followers: 'Right' })],
  })
  const content = { ...breakdown, updatedAt: expect.any(Number), id: expect.any(String), patterns: [{ ...breakdown.patterns[0], id: expect.any(String) }] }
  const exported = [
    asFile(exportBackup([{ ...breakdown, folder: ['Lessons'] }], [{ id: 'l', name: 'Drill' }], [{ id: 'f', path: ['Lessons'] }, { id: 'g', path: ['Empty'] }])),
    asFile(exportBreakdown(breakdown)),
  ]
  expect(exported.map(file => file.schemaVersion)).toEqual([2, 2])
  const backup = parseImport(exported[0])
  expect(backup.breakdowns).toEqual([{ ...content, folder: ['Lessons'] }])
  expect(backup.library.map(entry => entry.name)).toEqual(['Drill'])
  expect(backup.folders).toEqual([['Lessons'], ['Empty']])
  const single = parseImport(exported[1])
  expect(single.breakdowns).toEqual([content])
  for (const { breakdowns: [copy] } of [backup, single]) {
    expect(copy.id).not.toBe(breakdown.id)
    expect(copy.patterns[0].id).not.toBe(breakdown.patterns[0].id)
  }

  // One from before exports said exactly which format they have.
  const old = parseImport(recordsBackup())
  const segments = (notes: string) => [
    { id: expect.any(String), title: 'Whip', notes: 'Slow https://example.com/whip', leaders: 'Left', followers: 'Right', timestamp: 3.5 },
    { id: expect.any(String), title: 'Tuck', notes, leaders: '', followers: '', timestamp: null },
  ]
  const turn = {
    id: expect.any(String), description: 'For Friday', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'turn.mp4' }, folder: ['Lessons'],
    createdAt: 1_798_500_000_000, updatedAt: expect.any(Number),
  }
  expect(old).toEqual({
    breakdowns: [
      { ...turn, title: 'Turn', slug: 'Turn', patterns: segments('From one tab') },
      {
        id: expect.any(String), title: 'Basics', slug: 'Basics', description: '', song: '', bpm: null, video: null, createdAt: 1_700_000_000_000, updatedAt: expect.any(Number),
        patterns: [{ id: expect.any(String), title: 'Anchor', notes: 'Never stored', leaders: '', followers: '', timestamp: null }],
      },
      { ...turn, title: 'Turn (other version)', slug: 'Turn_other_version', patterns: segments('From the other tab') },
    ],
    library: [{ id: expect.any(String), name: 'Pivot' }, { id: expect.any(String), name: 'Slingshot' }],
    folders: [['Empty'], ['Lessons'], ['Lessons', 'Unsaved']],
  })
  const ids = [...recordsBackup().plans, ...recordsBackup().plans.flatMap(item => item.patterns), ...recordsBackup().library].map(item => item.id)
  for (const item of [...old.breakdowns, ...old.breakdowns.flatMap(item => item.patterns), ...old.library]) expect(ids).not.toContain(item.id)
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
