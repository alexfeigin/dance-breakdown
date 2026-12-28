import { beforeEach, expect, it, vi } from 'vitest'
import { discoverWorkspace } from '../drive'
import * as errors from '../driveErrors'
import { makeBreakdown, makeSegment } from '../seed'
import { exportBreakdown } from '../transfer'
import type { Breakdown } from '../types'
import { FakeDrive } from './fakeDrive'
import { resetKv } from './fakeKv'

vi.mock('../kv', () => import('./fakeKv'))
beforeEach(resetKv)

/** The app after a reload: only what the browser stored is left. */
async function reload() {
  vi.resetModules()
  // Drive outlives the page, and its errors are told apart by class.
  vi.doMock('../driveErrors', () => errors)
  return import('./work')
}
async function connect() {
  const drive = new FakeDrive(crypto.randomUUID())
  const { signal } = new AbortController()
  const target = { ...await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal), drive, signal }
  /** The next request of this kind arrives, but its answer doesn't. */
  function lose(request: 'upload' | 'createFolder' | 'copy') {
    const send = drive[request].bind(drive) as (...args: unknown[]) => Promise<never>
    vi.spyOn(drive, request).mockImplementationOnce(async (...args: unknown[]) => {
      await send(...args)
      throw new errors.ConnectionLost()
    })
  }
  const names = (folder = target.breakdowns) => drive.files.filter(file => file.parents?.includes(folder.id) && !file.trashed).map(file => file.name)
  const content = async (id: string): Promise<Breakdown> => JSON.parse(await drive.contents.get(id)!.text()).plans[0]
  return { drive, target, lose, names, content }
}
const lesson = (fields: Partial<Breakdown> = {}) => ({ ...makeBreakdown({ title: 'Turn', patterns: [makeSegment({ title: 'A' })] }), ...fields })
const clip = new File(['recording'], 'practice.mp4', { type: 'video/mp4' })

it('a save whose answers were lost makes one of each file, also after a reload and an edit', async () => {
  const { drive, target, lose, names, content } = await connect()
  const breakdown = lesson({ folder: ['Lessons'], video: { kind: 'local', fileName: clip.name } })
  for (const request of ['upload', 'createFolder'] as const) {
    lose(request)
    await expect((await reload()).save(target, breakdown, clip)).rejects.toThrow()
  }
  // Everything else is in Drive already, so this is the document.
  lose('upload')
  await expect((await reload()).save(target, breakdown, clip)).rejects.toThrow()
  const [lessons] = drive.files.filter(file => file.name === 'Lessons')
  expect(names(lessons)).toEqual(['Turn.breakdown'])

  // Edited and moved to another folder since. The recording is in Drive, so it isn't needed again.
  Object.assign(breakdown, { title: 'Turn 2', description: 'Edited', folder: ['Elsewhere'] })
  const { file, saved } = await (await reload()).save(target, breakdown)
  expect([names(target.videos), names(), names(lessons)]).toEqual([['practice.mp4'], ['Lessons'], ['Turn 2.breakdown']])
  expect(await content(file.id)).toMatchObject({ title: 'Turn 2', description: 'Edited', video: { kind: 'drive' } })
  expect(saved.title).toBe('Turn 2')
})

it('what the user did in Drive with an earlier try is left alone', async () => {
  const { drive, target, lose, names, content } = await connect()
  const breakdown = lesson()
  lose('upload')
  await expect((await reload()).save(target, breakdown)).rejects.toThrow()
  const [earlier] = drive.files.filter(file => file.name === 'Turn.breakdown')
  const changed = { ...await content(earlier.id), description: 'Edited on a phone' }
  await drive.upload({ id: earlier.id, data: new Blob([JSON.stringify(exportBreakdown(changed))]) }, target.signal)
  await expect((await reload()).save(target, breakdown)).rejects.toThrow('was changed there since')
  await (await reload()).save(target, breakdown)
  expect(names()).toHaveLength(2)
  expect((await content(earlier.id)).description).toBe('Edited on a phone')

  // In the trash means that it isn't wanted, so the next save makes a new one.
  const other = lesson({ title: 'Whip' })
  lose('upload')
  await expect((await reload()).save(target, other)).rejects.toThrow()
  drive.files.find(file => file.name === 'Whip.breakdown')!.trashed = true
  await (await reload()).save(target, other)
  expect(names().filter(name => name === 'Whip.breakdown')).toHaveLength(1)
})

it('a copy whose answers were lost makes one Breakdown and one Video, also after a reload', async () => {
  const { drive, target, lose, names } = await connect()
  const { readCopySource } = await import('../driveCopy')
  await drive.upload({ id: 'clip', create: { parent: 'teacher', name: 'Class.mp4' }, data: clip }, target.signal)
  await drive.upload({ id: 'doc', create: { parent: 'teacher', name: 'Lesson.breakdown' },
    data: new Blob([JSON.stringify(exportBreakdown(lesson({ video: { kind: 'drive', id: 'clip' } })))], { type: 'application/json' }) }, target.signal)
  const source = () => readCopySource(drive, { id: 'doc' }, target.signal)
  lose('copy')
  await expect((await reload()).copy(target, await source(), 'copy')).rejects.toThrow()
  lose('upload')
  await expect((await reload()).copy(target, await source(), 'copy')).rejects.toThrow()
  await (await reload()).copy(target, await source(), 'copy')
  expect([names().length, names(target.videos).length]).toEqual([1, 1])
})
