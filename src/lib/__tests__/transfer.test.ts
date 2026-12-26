import { expect, it } from 'vitest'
import { makeBreakdown, makePattern } from '../seed'
import { exportBackup, exportBreakdown, parseImport } from '../transfer'

const asFile = (data: unknown) => JSON.parse(JSON.stringify(data))
const file = (plans: unknown[], schemaVersion = 1) => ({ app: 'wcs-sequence-planner', schemaVersion, plans })

it('round-trips a backup and a single Breakdown with fresh IDs', () => {
  const plan = makeBreakdown({
    title: 'Lesson', description: 'Review', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'a.mp4' },
    patterns: [makePattern({ title: 'Whip', timestamp: 3, notes: 'Step', leaders: 'Left', followers: 'Right' })],
  })
  const content = { ...plan, updatedAt: expect.any(Number), id: expect.any(String), patterns: [{ ...plan.patterns[0], id: expect.any(String) }] }
  const backup = parseImport(asFile(exportBackup([{ ...plan, folder: ['Lessons'] }], [{ id: 'l', name: 'Drill' }], [
    { id: 'f', path: ['Lessons'] }, { id: 'g', path: ['Empty'] },
  ])))
  expect(backup.breakdowns).toEqual([{ ...content, folder: ['Lessons'] }])
  expect(backup.library.map(entry => entry.name)).toEqual(['Drill'])
  expect(backup.folders).toEqual([['Lessons'], ['Empty']])
  const single = parseImport(asFile(exportBreakdown(plan)))
  expect(single.breakdowns).toEqual([content])
  for (const { breakdowns: [copy] } of [backup, single]) {
    expect(copy.id).not.toBe(plan.id)
    expect(copy.patterns[0].id).not.toBe(plan.patterns[0].id)
  }
})

it('opens old and incomplete files and rejects junk', () => {
  const first = (data: unknown) => parseImport(data).breakdowns[0]
  expect(first([{ title: 'Starter step', followers: 'x' }]).patterns[0], 'the first format').toMatchObject({ title: 'Starter step', followers: 'x', timestamp: null })
  expect(first(file([{ title: 'Old', patterns: [] }]))).toMatchObject({ song: '', bpm: null })
  expect(first(file([{ title: 'Old', patterns: [], video: { kind: 'youtube', url: 'youtu.be/dQw4w9WgXcQ' } }])).video)
    .toEqual({ kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' })
  const tempos = ['96', 95.6, 'fast', 5, 1000].map(bpm => first(file([{ title: 'T', bpm, patterns: [] }])).bpm)
  expect(tempos).toEqual([96, 96, null, null, null])
  for (const junk of [{ foo: 1 }, [], [{ notes: 'no title' }], file([{ title: 'x' }])]) expect(() => parseImport(junk)).toThrow()
  expect(() => parseImport(file([], 99))).toThrow(/newer/)
})
