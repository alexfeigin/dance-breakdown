import { afterEach, expect, it, vi } from 'vitest'
import { discoverWorkspace, DriveError, type Drive, type DriveFile } from '../drive'
import { openDocument, saveLocal } from '../driveDocuments'
import { findDestination, folderPathOf } from '../driveFolders'
import { GrantExpired } from '../driveResponse'
import { MissingFile } from '../fileTransfers'
import { makeBreakdown, makePattern } from '../seed'
import type { Breakdown } from '../types'
import { FakeDrive } from './fakeDrive'

afterEach(() => vi.unstubAllGlobals())

/** `pageSize` 1 puts every folder on its own page. */
async function connect() {
  const drive = new FakeDrive(crypto.randomUUID(), 1)
  const { signal } = new AbortController()
  const target = { ...await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal), drive, signal }
  const folder = (name: string, parent: DriveFile = target.breakdowns) => drive.seedFolder(parent.id, name, true)
  const named = (name: string) => drive.files.filter(file => file.name === name)
  const find = (path: string[], chosen: (DriveFile | undefined)[] = []) => findDestination(target, path, chosen, signal)
  const save = async (plan: Breakdown, attempt = signal) =>
    saveLocal(target, plan, undefined, attempt, vi.fn(), await find(plan.folder ?? []))
  return { drive, signal, target, folder, named, find, save }
}
const lesson = (folder: string[], title = 'Turn') => makeBreakdown({ title, folder, patterns: [makePattern({ title: 'A', timestamp: 1 })] })

it('reuses every existing folder across pages, creates only the missing ones and keeps the path out of the file', async () => {
  const { drive, target, folder, named, save, signal } = await connect()
  folder('Other')
  const lessons = folder('Lessons')
  const plan = lesson(['Lessons', 'Spring/Summer', 'Footwork'])
  const { file, folders, plan: saved } = await save(plan)
  expect(named('Lessons')).toEqual([lessons])
  const [season] = named('Spring/Summer')
  const [footwork] = named('Footwork')
  expect([season.parents, footwork.parents, file.parents]).toEqual([[lessons.id], [season.id], [footwork.id]])
  expect(folders.map(item => item.id)).toEqual([target.breakdowns.id, lessons.id, season.id, footwork.id])
  expect(saved).not.toHaveProperty('folder')
  expect(await drive.contents.get(file.id)!.text()).not.toContain('Footwork')
  expect((await openDocument(drive, file, signal)).plan).toEqual(saved)
  await save(lesson(['Lessons', 'Spring/Summer', 'Footwork'], 'Second'))
  expect(drive.files.filter(item => item.mimeType === lessons.mimeType)).toHaveLength(7)
})

it('ignores capitals and spaces around a name, and prefers the exact one', async () => {
  const { folder, find } = await connect()
  const loose = folder(' lessons ')
  expect((await find(['Lessons'])).found.at(-1)).toEqual(loose)
  const exact = folder('Lessons')
  expect((await find(['Lessons'])).found.at(-1)).toEqual(exact)
})

it('asks which of several folders to use, and creates nothing until then', async () => {
  const { drive, folder, find, target, signal } = await connect()
  const [, second] = [folder('Lessons'), folder('Lessons')]
  const inner = folder('Footwork', second)
  const before = drive.files.length
  const asked = await find(['Lessons', 'Footwork'])
  expect(asked.several?.map(item => item.id)).toHaveLength(2)
  await expect(saveLocal(target, lesson(['Lessons', 'Footwork']), undefined, signal, vi.fn(), asked)).rejects.toThrow('folders in Drive changed')
  expect(drive.files).toHaveLength(before)
  const chosen = await find(['Lessons', 'Footwork'], [second])
  expect(chosen).toMatchObject({ found: [{}, { id: second.id }, { id: inner.id }], missing: [] })
  const { file } = await saveLocal(target, lesson(['Lessons', 'Footwork']), undefined, signal, vi.fn(), chosen)
  expect(file.parents).toEqual([inner.id])
})

it.each(['fails', 'is incomplete'])('stops without creating anything when a listing %s', async how => {
  const { drive, find, save } = await connect()
  const confirmed = await find(['Lessons'])
  expect(confirmed.missing).toEqual(['Lessons'])
  const before = drive.files.length
  if (how === 'fails') drive.listError = new DriveError('Drive could not reach your workspace.')
  else drive.incompleteSearch = true
  await expect(find(['Lessons'])).rejects.toThrow()
  await expect(save(lesson(['Lessons']))).rejects.toThrow()
  expect(drive.files).toHaveLength(before)
})

it('stops when the listing fails after the user confirmed', async () => {
  const { drive, target, signal, find } = await connect()
  const confirmed = await find(['Lessons'])
  const before = drive.files.length
  drive.incompleteSearch = true
  await expect(saveLocal(target, lesson(['Lessons']), undefined, signal, vi.fn(), confirmed)).rejects.toThrow('incomplete')
  expect(drive.files).toHaveLength(before)
})

it('finds a folder whose create answer was lost, and one made before the document failed', async () => {
  const { drive, named, save } = await connect()
  const plan = lesson(['Lessons', 'Footwork'])
  const create = drive.createFolder.bind(drive)
  vi.spyOn(drive, 'createFolder').mockImplementationOnce(async (...args) => {
    await create(...args)
    throw Error('Response lost')
  })
  await expect(save(plan)).rejects.toThrow('Response lost')
  expect(named('Footwork')).toHaveLength(0)
  vi.spyOn(drive, 'upload').mockRejectedValueOnce(Error('Connection lost'))
  await expect(save(plan)).rejects.toThrow('Connection lost')
  await save(plan)
  expect([named('Lessons'), named('Footwork'), named('Turn.breakdown')].map(files => files.length)).toEqual([1, 1, 1])
})

it('a save cancelled while a folder is being created waits for Drive, so a retry finds it', async () => {
  const { drive, named, save } = await connect()
  const attempt = new AbortController()
  const create = drive.createFolder.bind(drive)
  let landed!: () => void
  const slow = new Promise<void>(resolve => { landed = resolve })
  vi.spyOn(drive, 'createFolder').mockImplementationOnce(async (...args: Parameters<Drive['createFolder']>) => {
    // The request is not cancelled with the save.
    expect(args[2]).toBeUndefined()
    attempt.abort()
    await slow
    return create(args[0], args[1])
  })
  const first = save(lesson(['Lessons']), attempt.signal)
  first.catch(() => {})
  await vi.waitFor(() => expect(attempt.signal.aborted).toBe(true))
  const second = save(lesson(['Lessons']))
  landed()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  await second
  expect(named('Lessons')).toHaveLength(1)
})

it('two saves at once create each folder once', async () => {
  const { drive, named, target, find, signal } = await connect()
  const create = drive.createFolder.bind(drive)
  vi.spyOn(drive, 'createFolder').mockImplementation(async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 5))
    return create(...args)
  })
  const path = ['Lessons', 'Footwork']
  // Both were confirmed while neither folder existed.
  const confirmed = [await find(path), await find(path)]
  const saved = await Promise.all(confirmed.map((destination, i) =>
    saveLocal(target, lesson(path, 'Turn ' + i), undefined, signal, vi.fn(), destination)))
  expect([named('Lessons').length, named('Footwork').length]).toEqual([1, 1])
  expect(saved.map(({ file }) => file.parents)).toEqual([[named('Footwork')[0].id], [named('Footwork')[0].id]])
})

it.each(['shared', 'someone else’s'])('saves to Breakdowns when a folder on the way is %s', async how => {
  const { target, folder, find, save, named } = await connect()
  const lessons = folder('Lessons')
  if (how === 'shared') lessons.shared = true
  else lessons.ownedByMe = false
  expect(await find(['Lessons', 'Footwork'])).toMatchObject({ found: [target.breakdowns], missing: [], shared: { id: lessons.id } })
  const { file } = await save(lesson(['Lessons', 'Footwork']))
  expect(file.parents).toEqual([target.breakdowns.id])
  expect(named('Footwork')).toHaveLength(0)
})

it.each(['shared', 'moved', 'trashed'])('stops, before sending the video, when the confirmed folder was %s meanwhile', async how => {
  const { drive, target, folder, find, signal } = await connect()
  const lessons = folder('Lessons')
  const other = folder('Other')
  const plan = { ...lesson(['Lessons']), video: { kind: 'local' as const, fileName: 'clip.mp4' } }
  const confirmed = await find(['Lessons'])
  if (how === 'shared') lessons.shared = true
  else if (how === 'moved') lessons.parents = [other.id]
  else lessons.trashed = true
  const file = new File(['recording'], 'clip.mp4', { type: 'video/mp4' })
  const before = drive.files.length
  await expect(saveLocal(target, plan, file, signal, vi.fn(), confirmed)).rejects.toThrow()
  expect(drive.files).toHaveLength(before)
})

it.each(['Breakdowns is shared', 'the Breakdown is damaged'])('creates no folder for a save that is refused because %s', async why => {
  const { drive, target, save } = await connect()
  const plan = lesson(['Lessons', 'Footwork'])
  if (why === 'Breakdowns is shared') target.breakdowns.shared = true
  else plan.patterns[0].timestamp = -1
  const before = drive.files.length
  await expect(save(plan)).rejects.toThrow(why === 'Breakdowns is shared' ? 'private' : 'Damaged')
  expect(drive.files).toHaveLength(before)
})

it('refuses a chosen folder that is somewhere else', async () => {
  const { folder, find, target } = await connect()
  const outside = folder('Lessons', target.videos)
  await expect(find(['Lessons'], [outside])).rejects.toThrow('directly inside “Breakdowns”')
})

it('asks Drive nothing extra for a Breakdown at the top level', async () => {
  const { drive, target, save } = await connect()
  const list = vi.spyOn(drive, 'list')
  expect((await save(lesson([]))).file.parents).toEqual([target.breakdowns.id])
  expect(list).not.toHaveBeenCalled()
})

it('reads the folder of an owned file, and none when it can’t be known', async () => {
  const { drive, target, folder, save, signal } = await connect()
  const { file, folders } = await save(lesson(['Lessons', 'Spring/Summer']))
  expect(await folderPathOf(target, file, signal)).toEqual(['Lessons', 'Spring/Summer'])
  expect(await folderPathOf(target, { ...file, ownedByMe: false }, signal)).toEqual([])
  expect(await folderPathOf(target, { ...file, parents: undefined }, signal)).toEqual([])
  expect(await folderPathOf(target, { ...file, parents: [folder('Elsewhere', target.videos).id] }, signal)).toEqual([])
  const metadata = vi.spyOn(drive, 'metadata')
  metadata.mockRejectedValueOnce(new MissingFile('Missing'))
  expect(await folderPathOf(target, file, signal)).toEqual([])
  // These say nothing about the folder, so the copy must not land somewhere else because of them.
  for (const cause of [new GrantExpired(), Error('Offline')]) {
    metadata.mockRejectedValueOnce(cause)
    await expect(folderPathOf(target, file, signal)).rejects.toBe(cause)
  }
  expect(folders).toHaveLength(3)
})
