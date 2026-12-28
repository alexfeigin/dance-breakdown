import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DriveFile } from '../drive/drive'
import * as errors from '../drive/driveErrors'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { exportBreakdown } from '../breakdown/transfer'
import type { Breakdown } from '../breakdown/types'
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
  vi.doMock('../drive/driveErrors', () => errors)
  return import('./work')
}
async function connect() {
  await reload()
  const { discoverWorkspace } = await import('../drive/drive')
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

it('lost answers make nothing twice, also after a reload and an edit', async () => {
  for (const again of ['the user saves again', 'the app goes on']) {
    const { drive, target, lose, names, content } = await connect()
    const breakdown = lesson({ folder: ['Lessons'], video: { kind: 'local', fileName: clip.name } })
    for (const request of ['upload', 'createFolder'] as const) {
      lose(request)
      await expect((await reload()).save(target, breakdown, clip), again).rejects.toThrow()
    }
    // Everything else is in Drive already, so this is the document.
    lose('upload')
    await expect((await reload()).save(target, breakdown, clip), again).rejects.toThrow()
    const [lessons] = drive.files.filter(file => file.name === 'Lessons')
    expect(names(lessons), again).toEqual(['Turn.breakdown'])

    // Edited and moved to another folder since.
    Object.assign(breakdown, { title: 'Turn 2', description: 'Edited', folder: ['Elsewhere'] })
    const app = await reload()
    // The recording is in Drive, so the app doesn't need it again.
    const { file, saved } = await (again === 'the app goes on' ? app.resumeSave(target, breakdown) : app.save(target, breakdown, clip))
    expect([names(target.videos), names(), names(lessons)], again).toEqual([['practice.mp4'], ['Lessons'], ['Turn 2.breakdown']])
    const recording = drive.files.find(item => item.name === 'practice.mp4')!
    expect(await content(file.id), again).toMatchObject({ title: 'Turn 2', description: 'Edited', video: { kind: 'drive', id: recording.id } })
    expect(saved.title, again).toBe('Turn 2')
  }

  const { drive, target, lose, names } = await connect()
  // A new folder. Asked for again after the first was deleted, it is made again.
  const add = async () => {
    await reload()
    return (await import('../drive/driveLibrary')).addFolder(target, [target.breakdowns], 'Practice', target.signal)
  }
  lose('createFolder')
  await expect(add()).rejects.toThrow()
  await add()
  expect(names()).toEqual(['Practice'])
  drive.files.find(file => file.name === 'Practice')!.trashed = true
  await add()
  expect(names()).toEqual(['Practice'])
})

it('an earlier try that was changed, shared or deleted in Drive is left alone', async () => {
  const { drive, target, lose, names, content } = await connect()
  const metadata = drive.metadata.bind(drive)
  const send = async (file: DriveFile, description: string) => {
    const changed = { ...await content(file.id), description }
    await drive.upload({ id: file.id, data: new Blob([JSON.stringify(exportBreakdown(changed))]) }, target.signal)
  }
  const edit = 'Private edit'
  const cases: [title: string, since: (file: DriveFile) => unknown, told: string | undefined, theirs: string, mine: string][] = [
    ['Changed', file => send(file, 'Edited on a phone'), 'was changed there since', 'Edited on a phone', edit],
    ['Shared', file => { file.shared = true }, 'now shared', '', ''],
    ['Shared, then edited here', file => { file.shared = true }, 'now shared', '', edit],
    // Private when the app looks for it, and shared right before the newer edit is sent.
    ['Shared at the last moment', file => {
      vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
        const seen = { ...await metadata(ref) }
        if (ref.id === file.id) file.shared = true
        return seen
      })
    }, 'now shared', '', edit],
    // In the trash means that it isn't wanted, so nothing has to be told.
    ['Deleted', file => { file.trashed = true }, undefined, '', edit],
  ]
  for (const [title, since, told, theirs, mine] of cases) {
    const breakdown = lesson({ title })
    lose('upload')
    await expect((await reload()).save(target, breakdown), title).rejects.toThrow()
    const earlier = drive.files.find(file => file.name === title + '.breakdown')!
    await since(earlier)
    breakdown.description = mine
    if (told) await expect((await reload()).save(target, breakdown), title).rejects.toThrow(told)
    const { file } = await (await reload()).save(target, breakdown)
    expect(file.id, title).not.toBe(earlier.id)
    expect(file.shared, title).toBe(false)
    expect((await content(earlier.id)).description, title).toBe(theirs)
    expect((await content(file.id)).description, title).toBe(mine)
    expect(names().filter(name => name === title + '.breakdown'), title).toHaveLength(told ? 2 : 1)
  }
})

it('while the browser can’t read or store what was done, nothing is sent and nothing stopped comes back', async () => {
  fakeStorage()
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

  // Stopped by the user, until they ask for it again.
  commit.mockImplementation(async () => {})
  await reload()
  const store = await import('../drive/workStore')
  const work = (await store.loadWork({ kind: 'save', account: target.account.permissionId, of: breakdown.id }))!
  const going = async () => (await (await reload(), import('../drive/workStore'))).unfinishedWork(work.account)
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
  await expect((await reload()).resumeSave(target, replaced)).rejects.toThrow('changed or deleted')
  // With the file opened again, it goes there once more.
  const { file } = await (await reload()).save(target, replaced, clip)
  expect((await content(file.id)).video).not.toMatchObject({ id: recording.id })
  expect(names()).toHaveLength(count)

  // Removed from the Breakdown here.
  const removed = await start()
  removed.video = null
  await expect((await reload()).resumeSave(target, removed)).rejects.toThrow('Video was changed')
})
