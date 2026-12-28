import { expect, it, vi } from 'vitest'
import { discoverWorkspace } from '../drive/drive'
import { DriveError } from '../drive/driveErrors'
import { changeVideo } from '../drive/driveVideoChoice'
import { deleteDocument, deleteItemForever, restoreItem, trashItem } from '../drive/driveTrash'
import { moveItem } from '../drive/driveMove'
import { offerVideoTrash, videoUses } from '../drive/driveVideoUses'
import { openDocument } from '../drive/driveDocuments'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { FakeDrive } from './fakeDrive'
import { save } from './work'

const clip = new File(['first'], 'dance.mp4', { type: 'video/mp4' })
async function setup() {
  const drive = new FakeDrive(crypto.randomUUID())
  const signal = new AbortController().signal
  const folders = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const target = { ...folders, drive, signal }
  const sample = makeBreakdown({
    title: 'First', video: { kind: 'local', fileName: clip.name },
    patterns: [makeSegment({ title: 'Spin', timestamp: 2, notes: 'Step', leaders: 'Left', followers: 'Right' })],
  })
  const { file } = await save(target, sample, clip, signal)
  const { breakdown } = await openDocument(drive, file, signal)
  const video = drive.files.find(item => item.name === clip.name)!
  return { target, drive, signal, file, breakdown, video }
}

it('refuses to move, trash or give a new Video to an item that changed', async () => {
  const { target, drive, signal, file, video } = await setup()
  const folder = drive.seedFolder(target.videos.id, 'Private', true)
  const move = (path = [target.videos, folder]) => moveItem(drive, [target.videos], video, path, signal, async () => true)
  await expect(move([target.breakdowns])).rejects.toThrow('library')
  const inside = drive.seedFolder(folder.id, 'Inside', true)
  await expect(moveItem(drive, [target.videos], folder, [target.videos, folder, inside], signal, async () => true)).rejects.toThrow('library')
  folder.capabilities = {}
  await expect(move()).rejects.toThrow('writable')
  folder.capabilities = { canAddChildren: true }
  folder.parents = ['elsewhere']
  await expect(move()).rejects.toThrow('moved')
  expect(video.parents).toEqual([target.videos.id])
  folder.parents = [target.videos.id]
  video.parents = ['elsewhere']
  await expect(move()).rejects.toThrow('Refresh if the item moved')
  expect(video.parents).toEqual(['elsewhere'])

  file.capabilities!.canTrash = false
  await expect(deleteDocument(drive, file, signal)).rejects.toThrow('Cannot trash')
  expect(file.trashed).toBeFalsy()
  // Saved from another tab after the tile was checked.
  file.capabilities!.canTrash = true
  await expect(deleteDocument(drive, { ...file, sha256Checksum: 'f'.repeat(64) }, signal)).rejects.toThrow('Could not confirm')
  expect(file.trashed).toBeFalsy()

  // A folder or a Video goes only as it was listed.
  const listed = structuredClone(video)
  video.name = 'Renamed.mp4'
  await expect(trashItem(drive, listed, signal)).rejects.toThrow('not deleted')
  expect(video.trashed).toBeFalsy()

  // A new Video doesn't overwrite a Breakdown that was edited during the upload.
  const edited = await setup()
  const seen = structuredClone(edited.file)
  const upload = edited.drive.upload.bind(edited.drive)
  const writes = vi.spyOn(edited.drive, 'upload').mockImplementationOnce(async (...args) => {
    const result = await upload(...args)
    edited.file.sha256Checksum = 'f'.repeat(64)
    return result
  })
  await expect(changeVideo(edited.target, seen, edited.breakdown, new File(['second'], 'new.mp4', { type: 'video/mp4' }), edited.signal, vi.fn())).rejects.toThrow('changed')
  expect(writes.mock.calls.map(([{ data }]) => data.type)).toEqual(['video/mp4'])
})

it('checks nested, shared and newly added uses before a Video is trashed', async () => {
  const { target, drive, signal, file, breakdown, video } = await setup()
  const { file: other } = await save(target, { ...breakdown, id: crypto.randomUUID(), title: 'Second' }, undefined, signal)
  const folder = drive.seedFolder(target.breakdowns.id, 'Workshop', true)
  other.parents = [drive.seedFolder(folder.id, 'Day two', true).id]
  await changeVideo(target, file, breakdown, null, signal, vi.fn())
  const known = new Map<string, typeof other>()
  const ask = vi.fn(async () => true)
  const check = () => offerVideoTrash(target, async () => known, video, signal, ask)
  await check()
  other.parents = ['outside']
  known.set(other.id, other)
  await check()
  expect(ask).not.toHaveBeenCalled()
  known.clear()
  ask.mockImplementationOnce(async () => { other.parents = [folder.id]; return true })
  await expect(check()).rejects.toThrow('changed')
  expect(video.trashed).toBeFalsy()
  other.trashed = true
  ask.mockResolvedValueOnce(false)
  await check()
  expect(video.trashed).toBeFalsy()
  drive.writable = false
  await expect(check()).rejects.toThrow('moving the Video')
  expect(video.trashed).toBeFalsy()
  drive.writable = true
  await check()
  expect(video.trashed).toBe(true)
})

it('counts the uses of a deleted Video only when all of them can be read', async () => {
  const { target, drive, signal, video, breakdown } = await setup()
  await save(target, { ...breakdown, id: crypto.randomUUID(), title: 'Second' }, undefined, signal)
  await save(target, { ...breakdown, id: crypto.randomUUID(), title: 'Without', video: null }, undefined, signal)
  const count = () => videoUses(target, async () => new Map(), ref => openDocument(drive, ref, signal), new Set([video.id]), signal)
  await trashItem(drive, video, signal)
  expect(await count()).toBe(2)
  drive.incompleteSearch = true
  await expect(count()).rejects.toThrow()
})

it('an item whose folder is in the trash too comes back to the top of its library', async () => {
  const { target, drive, signal, video, file } = await setup()
  const outer = drive.seedFolder(target.videos.id, 'Outer', true)
  video.parents = [drive.seedFolder(outer.id, 'Inner', true).id]
  const inner = video.parents
  await trashItem(drive, video, signal)
  expect(await restoreItem(target, video.id, signal)).toMatchObject({ moved: false, file: { parents: inner } })
  await trashItem(drive, video, signal)
  await trashItem(drive, outer, signal)
  // Drive marks the folders inside a trashed one late, so the ones above are checked too.
  const get = drive.get.bind(drive)
  vi.spyOn(drive, 'get').mockImplementation(async id => id === inner[0] ? { ...await get(id), trashed: false } : get(id))
  expect(await restoreItem(target, video.id, signal)).toMatchObject({ moved: true, file: { parents: [target.videos.id] } })
  await expect(restoreItem(target, video.id, signal)).rejects.toThrow('already restored')
  expect(file.trashed).toBeFalsy()

  // Restored elsewhere, then deleted with its folder. An older list must not take it out of there, or for good.
  const folder = drive.seedFolder(target.breakdowns.id, 'Course', true)
  file.parents = [folder.id]
  await trashItem(drive, folder, signal)
  await expect(restoreItem(target, file.id, signal)).rejects.toThrow('part of a folder')
  await expect(deleteItemForever(drive, file.id, signal)).rejects.toThrow('part of a folder')
  expect(drive.files).toContain(file)

  // Its folder doesn't exist any more, and Drive puts it somewhere outside the library.
  await trashItem(drive, video, signal)
  video.parents = ['deleted forever']
  const update = drive.update.bind(drive)
  vi.spyOn(drive, 'update').mockImplementationOnce(async (...args) => Object.assign(await update(...args), { parents: ['root'] }))
  expect(await restoreItem(target, video.id, signal)).toMatchObject({ moved: true, file: { parents: [target.videos.id] } })
})

it('keeps the Video without asking when its uses or rights are uncertain', async () => {
  for (const fault of ['unowned', 'denied', 'incomplete', 'missing folder', 'damaged', 'not Video', 'shared', 'shared, but unlisted']) {
    const { target, drive, signal, file, breakdown, video } = await setup()
    await deleteDocument(drive, file, signal)
    if (fault === 'unowned') video.ownedByMe = false
    if (fault === 'denied') video.capabilities!.canTrash = false
    if (fault === 'incomplete') drive.incompleteSearch = true
    if (fault === 'missing folder') drive.getErrors.set(target.breakdowns.id, new DriveError('Missing'))
    if (fault === 'damaged') drive.files.push({ id: 'bad', parents: [target.breakdowns.id], name: 'bad.breakdown', mimeType: 'application/json' })
    if (fault === 'not Video') video.mimeType = 'application/pdf'
    if (fault.startsWith('shared')) {
      const { file: other } = await save(target, { ...breakdown, id: crypto.randomUUID(), title: 'Teacher' }, undefined, signal)
      Object.assign(other, { ownedByMe: false, parents: undefined })
      if (fault === 'shared, but unlisted') drive.sharedListIncomplete = true
    }
    const ask = vi.fn(async () => true)
    const result = offerVideoTrash(target, async () => new Map(), video, signal, ask)
    if (['incomplete', 'missing folder', 'damaged', 'shared, but unlisted'].includes(fault)) await expect(result).rejects.toThrow()
    else await result
    expect(ask).not.toHaveBeenCalled()
    expect(video.trashed).toBeFalsy()
  }

  // The same holds when they change while the question is on screen.
  for (const change of ['rename', 'revoke', 'abort']) {
    const { target, drive, file, signal, video } = await setup()
    await deleteDocument(drive, file, signal)
    const attempt = new AbortController()
    const update = vi.spyOn(drive, 'update')
    await expect(offerVideoTrash(target, async () => new Map(), video, attempt.signal, async () => {
      if (change === 'rename') video.name = 'Different'
      if (change === 'revoke') video.capabilities!.canTrash = false
      if (change === 'abort') attempt.abort()
      return true
    })).rejects.toThrow()
    expect(update).not.toHaveBeenCalled()
  }
})
