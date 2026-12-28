import { afterEach, expect, it, vi } from 'vitest'
import { discoverWorkspace, type DriveFile } from '../drive'
import { DriveError } from '../driveErrors'
import { openDocument, saveLocal } from '../driveDocuments'
import { findDestination } from '../driveFolders'
import { makeBreakdown, makeSegment } from '../seed'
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
  const save = async (breakdown: Breakdown, attempt = signal) =>
    saveLocal(target, breakdown, undefined, attempt, vi.fn(), await find(breakdown.folder ?? []))
  return { drive, signal, target, folder, named, find, save }
}
const lesson = (folder: string[], title = 'Turn') => makeBreakdown({ title, folder, patterns: [makeSegment({ title: 'A', timestamp: 1 })] })

it('reuses the folders of a path in Drive and creates each missing one once', async () => {
  const { drive, target, folder, named, find, save, signal } = await connect()
  folder('Other')
  const lessons = folder(' lessons ')
  const breakdown = lesson(['Lessons', 'Spring/Summer', 'Footwork'])
  const { file, folders, breakdown: saved } = await save(breakdown)
  expect(named('Lessons')).toEqual([])
  const [season] = named('Spring/Summer')
  const [footwork] = named('Footwork')
  expect([season.parents, footwork.parents, file.parents]).toEqual([[lessons.id], [season.id], [footwork.id]])
  expect(folders.map(item => item.id)).toEqual([target.breakdowns.id, lessons.id, season.id, footwork.id])
  expect(saved).not.toHaveProperty('folder')
  expect(await drive.contents.get(file.id)!.text()).not.toContain('Footwork')
  expect((await openDocument(drive, file, signal)).breakdown).toEqual(saved)
  await save(lesson(['Lessons', 'Spring/Summer', 'Footwork'], 'Second'))
  expect(drive.files.filter(item => item.mimeType === lessons.mimeType)).toHaveLength(7)

  // Two saves at once, both confirmed while neither folder existed.
  const create = drive.createFolder.bind(drive)
  vi.spyOn(drive, 'createFolder').mockImplementation(async (...args) => {
    await new Promise(resolve => setTimeout(resolve, 5))
    return create(...args)
  })
  const path = ['Archive', 'Summer']
  const confirmed = [await find(path), await find(path)]
  const both = await Promise.all(confirmed.map((destination, i) =>
    saveLocal(target, lesson(path, 'Turn ' + i), undefined, signal, vi.fn(), destination)))
  expect([named('Archive').length, named('Summer').length]).toEqual([1, 1])
  expect(both.map(({ file }) => file.parents)).toEqual([[named('Summer')[0].id], [named('Summer')[0].id]])
})

it('creates no folder in Drive after a failed listing or on the way through a shared one', async () => {
  const { drive, target, folder, find, save, named } = await connect()
  await find(['Lessons'])
  const before = drive.files.length
  drive.listError = new DriveError('Drive could not reach your workspace.')
  await expect(save(lesson(['Lessons']))).rejects.toThrow()
  drive.listError = undefined
  drive.incompleteSearch = true
  await expect(save(lesson(['Lessons']))).rejects.toThrow()
  drive.incompleteSearch = false
  expect(drive.files).toHaveLength(before)

  const lessons = folder('Lessons')
  for (const change of [{ shared: true }, { shared: false, ownedByMe: false }]) {
    Object.assign(lessons, change)
    expect(await find(['Lessons', 'Footwork'])).toMatchObject({ found: [target.breakdowns], missing: [], shared: { id: lessons.id } })
    const { file } = await save(lesson(['Lessons', 'Footwork']))
    expect(file.parents).toEqual([target.breakdowns.id])
    expect(named('Footwork')).toHaveLength(0)
  }
})
