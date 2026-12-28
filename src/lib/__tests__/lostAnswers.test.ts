import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as errors from '../driveErrors'
import { makeBreakdown, makeSegment } from '../seed'
import { exportBreakdown } from '../transfer'
import type { Breakdown } from '../types'
import { FakeDrive } from './fakeDrive'
import { commit, fakeStorage, read, resetKv } from './fakeKv'

vi.mock('../kv', () => import('./fakeKv'))
beforeEach(() => {
  resetKv()
  // A browser that has a database. Without one, the app remembers things only for the page.
  vi.stubGlobal('indexedDB', {})
})
afterEach(() => vi.unstubAllGlobals())

/** The app after a reload: only what the browser stored is left. */
async function reload() {
  vi.resetModules()
  // Drive outlives the page, and its errors are told apart by class.
  vi.doMock('../driveErrors', () => errors)
  return import('./work')
}
async function connect() {
  await reload()
  const { discoverWorkspace } = await import('../drive')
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
  const recording = drive.files.find(item => item.name === 'practice.mp4')!
  expect(await content(file.id)).toMatchObject({ title: 'Turn 2', description: 'Edited', video: { kind: 'drive', id: recording.id } })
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

it('newer private edits never follow a document that was shared meanwhile', async () => {
  const { drive, target, lose, content } = await connect()
  const breakdown = lesson()
  lose('upload')
  await expect((await reload()).save(target, breakdown)).rejects.toThrow()
  const earlier = drive.files.find(file => file.name === 'Turn.breakdown')!
  breakdown.description = 'Private edit'
  const app = await reload()
  // Private when the app looks for it, and shared right before the edit is sent.
  const metadata = drive.metadata.bind(drive)
  let looked = false
  vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
    const file = { ...await metadata(ref) }
    if (ref.id === earlier.id && !looked) looked = earlier.shared = true
    return file
  })
  await expect(app.save(target, breakdown)).rejects.toThrow('now shared')
  expect((await content(earlier.id)).description).toBe('')
  const { file } = await app.save(target, breakdown)
  expect(file.id).not.toBe(earlier.id)
  expect(await content(file.id)).toMatchObject({ description: 'Private edit' })
})

it('nothing is sent while the browser can’t read or store what was sent before', async () => {
  const { target, lose, names } = await connect()
  const breakdown = lesson()
  lose('upload')
  await expect((await reload()).save(target, breakdown)).rejects.toThrow()
  const app = await reload()
  read.mockRejectedValueOnce(new Error('Busy'))
  await expect(app.save(target, breakdown)).rejects.toThrow('can’t store')
  await app.save(target, breakdown)
  expect(names()).toEqual(['Turn.breakdown'])

  commit.mockRejectedValue(new Error('Full'))
  await expect(app.save(target, lesson({ title: 'Whip' }))).rejects.toThrow('can’t store')
  expect(names()).toEqual(['Turn.breakdown'])
})

it('a stopped save stays stopped after a reload, also if the database refuses that, until it is asked for again', async () => {
  fakeStorage()
  const { target } = await connect()
  const { saveWork } = await reload()
  const store = await import('../workStore')
  const work = await saveWork(target, lesson())
  const going = async () => (await (await reload(), import('../workStore'))).unfinishedWork(work.account)
  await store.keepWork(work)
  expect(await going()).toHaveLength(1)
  commit.mockRejectedValue(new Error('Full'))
  expect(await store.stopWork(work)).toBe(true)
  expect(await going()).toEqual([])
  commit.mockImplementation(async () => {})
  await store.keepWork(work)
  expect(await going()).toHaveLength(1)
})

it('a save doesn’t go on with another Video than the user agreed to', async () => {
  const { drive, target, lose, names, content } = await connect()
  const start = async () => {
    const breakdown = lesson({ title: crypto.randomUUID(), video: { kind: 'local', fileName: clip.name } })
    await (await reload()).save(target, lesson({ video: breakdown.video }), clip)
    lose('upload')
    await expect((await reload()).save(target, breakdown, clip)).rejects.toThrow()
    return breakdown
  }
  // Its document was sent, and then someone put other bytes into the Video.
  const replaced = await start()
  const count = names().length
  const recording = drive.files.find(file => file.name === clip.name)!
  await drive.upload({ id: recording.id, data: new Blob(['another recording']) }, target.signal)
  await expect((await reload()).save(target, replaced)).rejects.toThrow('changed or deleted')
  // With the file opened again, it goes there once more.
  const { file } = await (await reload()).save(target, replaced, clip)
  expect((await content(file.id)).video).not.toMatchObject({ id: recording.id })
  expect(names()).toHaveLength(count)

  // Removed from the Breakdown here.
  const { loadWork } = await import('../workStore')
  const removed = await start()
  const work = (await loadWork({ kind: 'save', account: target.account.permissionId, of: removed.id }))!
  const { saveLocal } = await import('../driveSave')
  removed.video = null
  await expect(saveLocal(target, work, () => removed, undefined, async () => {}, target.signal, vi.fn())).rejects.toThrow('Video was changed')
})

it('a new folder whose answer was lost isn’t made twice, also after a reload', async () => {
  const { drive, target, lose, names } = await connect()
  const add = async () => {
    await reload()
    return (await import('../driveLibrary')).addFolder(target, [target.breakdowns], 'Lessons', target.signal)
  }
  lose('createFolder')
  await expect(add()).rejects.toThrow()
  await add()
  expect(names()).toEqual(['Lessons'])
  // Asked for again after that worked, or after the first was deleted, it is a new one.
  drive.files.find(file => file.name === 'Lessons')!.trashed = true
  await add()
  expect(names()).toEqual(['Lessons'])
})

/** A teacher's Breakdown with a Video, to copy. */
async function teachersLesson({ drive, target }: Awaited<ReturnType<typeof connect>>) {
  const { readCopySource } = await import('../driveCopy')
  await drive.upload({ id: 'clip', create: { parent: 'teacher', name: 'Class.mp4' }, data: clip }, target.signal)
  const original = lesson({ video: { kind: 'drive', id: 'clip' } })
  const data = (changes = {}) => new Blob([JSON.stringify(exportBreakdown({ ...original, ...changes }))], { type: 'application/json' })
  await drive.upload({ id: 'doc', create: { parent: 'teacher', name: 'Lesson.breakdown' }, data: data() }, target.signal)
  return {
    source: () => readCopySource(drive, { id: 'doc' }, target.signal),
    edit: () => drive.upload({ id: 'doc', data: data({ description: 'Changed' }) }, target.signal),
  }
}

it('a copy whose answers were lost makes one Breakdown and one Video, also after a reload', async () => {
  const mine = await connect()
  const { target, lose, names } = mine
  const { source } = await teachersLesson(mine)
  lose('copy')
  await expect((await reload()).copy(target, await source(), 'copy')).rejects.toThrow()
  lose('upload')
  await expect((await reload()).copy(target, await source(), 'copy')).rejects.toThrow()
  await (await reload()).resumeCopy(target, 'doc')
  expect([names().length, names(target.videos).length]).toEqual([1, 1])
})

it('a copy that goes on after a reload stops if its source changed since', async () => {
  const mine = await connect()
  const { target, lose, names } = mine
  const { source, edit } = await teachersLesson(mine)
  lose('copy')
  await expect((await reload()).copy(target, await source(), 'copy')).rejects.toThrow()
  await edit()
  await expect((await reload()).resumeCopy(target, 'doc')).rejects.toThrow('changed in Drive')
  expect([names().length, names(target.videos).length]).toEqual([0, 1])
})
