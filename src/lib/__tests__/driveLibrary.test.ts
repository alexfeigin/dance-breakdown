import { expect, it, vi } from 'vitest'
import { discoverWorkspace, DriveError, folderType } from '../drive'
import { accessChange, changeVideo, deleteDocument, moveItem, offerVideoTrash } from '../driveLibrary'
import { downloadVideo } from '../driveVideo'
import { openDocument, saveLocal } from '../driveDocuments'
import { makeBreakdown, makePattern } from '../seed'
import { FakeDrive } from './fakeDrive'

const clip = new File(['first'], 'dance.mp4', { type: 'video/mp4' })
const replacement = new File(['second'], 'new.mp4', { type: 'video/mp4' })
async function setup() {
  const drive = new FakeDrive(crypto.randomUUID())
  const signal = new AbortController().signal
  const folders = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const target = { ...folders, drive, signal }
  const sample = makeBreakdown({
    title: 'First', video: { kind: 'local', fileName: clip.name },
    patterns: [makePattern({ title: 'Spin', timestamp: 2, notes: 'Step', leaders: 'Left', followers: 'Right' })],
  })
  const { file } = await saveLocal(target, sample, clip, signal, vi.fn())
  const { plan } = await openDocument(drive, file, signal)
  const video = drive.files.find(item => item.name === clip.name)!
  return { target, drive, signal, file, plan, video }
}

it('moves a reused video by ID and replaces only one reference, preserving every annotation', async () => {
  const { target, drive, signal, file, plan, video } = await setup()
  const { file: other } = await saveLocal(target, { ...plan, title: 'Second' }, undefined, signal, vi.fn())
  const folder = drive.seedFolder(target.videos.id, 'Dances', true)
  await moveItem(drive, [target.videos], video, [target.videos, folder], signal)
  video.name = 'Renamed.mp4'
  for (const doc of [file, other]) expect((await openDocument(drive, doc, signal)).plan.video).toEqual(plan.video)
  const saved = await changeVideo(target, file, plan, replacement, signal, vi.fn())
  expect(saved.plan.patterns).toEqual(plan.patterns)
  expect(saved.plan.video).not.toEqual(plan.video)
  expect((await openDocument(drive, other, signal)).plan.video).toEqual(plan.video)
  expect((await downloadVideo(target, video, signal, vi.fn())).name).toBe('Renamed.mp4')
  const restored = await changeVideo(target, file, saved.plan, video, signal, vi.fn())
  expect(restored.plan.video).toEqual(plan.video)
  expect(drive.contents.size).toBe(4)
})

it('refuses stale, cross-library and unwritable moves', async () => {
  const { target, drive, signal, video } = await setup()
  const folder = drive.seedFolder(target.videos.id, 'Private', true)
  const move = (path = [target.videos, folder]) => moveItem(drive, [target.videos], video, path, signal)
  await expect(move([target.breakdowns])).rejects.toThrow('library')
  folder.capabilities = {}
  await expect(move()).rejects.toThrow('writable')
  folder.capabilities = { canAddChildren: true }
  folder.parents = ['elsewhere']
  await expect(move()).rejects.toThrow('moved')
  expect(video.parents).toEqual([target.videos.id])
})

it('lets an owner move items into and out of shared folders', async () => {
  const { target, drive, signal, video } = await setup()
  const shared = drive.seedFolder(target.videos.id, 'With partner', true)
  shared.shared = true
  await moveItem(drive, [target.videos], video, [target.videos, shared], signal)
  expect(video.parents).toEqual([shared.id])
  await moveItem(drive, [target.videos, shared], video, [target.videos], signal)
  expect(video.parents).toEqual([target.videos.id])
  target.videos.shared = true
  const folder = drive.seedFolder(target.videos.id, 'Private', true)
  await moveItem(drive, [target.videos], video, [target.videos, folder], signal)
  expect(video.parents).toEqual([folder.id])
})

it('describes inherited access a move removes or adds, ignoring folders both paths share', () => {
  const folder = (id: string, shared: boolean) => ({ id, name: id, mimeType: folderType, shared })
  const root = folder('Videos', true)
  const partner = folder('Partner', true)
  const studio = folder('Studio', true)
  const own = folder('Own', false)
  expect(accessChange([root, own], [root], true)).toBe('')
  expect(accessChange([root, partner], [root, own], false)).toBe('People with access to “Partner” may lose access to this item.')
  expect(accessChange([root, own], [root, studio], true)).toBe('People with access to “Studio” will gain access to it.')
  expect(accessChange([root, partner], [root, studio], true))
    .toBe('We’ll try to keep access for people who use this item through “Partner”. We’ll flag any access we can’t confirm. People with access to “Studio” will gain access to it.')
})

it('checks live document and video permissions and retains the original on write failure', async () => {
  const { target, drive, signal, file, plan, video } = await setup()
  const change = () => changeVideo(target, file, plan, replacement, signal, vi.fn())
  file.capabilities!.canEdit = false
  await expect(change()).rejects.toThrow('denied')
  await expect(deleteDocument(drive, file, signal)).rejects.toThrow('Cannot trash')
  expect(drive.contents.size).toBe(2)
  file.capabilities!.canEdit = true
  file.capabilities!.canTrash = false
  await expect(deleteDocument(drive, file, signal)).rejects.toThrow('Cannot trash')
  video.capabilities!.canDownload = false
  await expect(changeVideo(target, file, plan, video, signal, vi.fn())).rejects.toThrow('downloadable')
  drive.writable = false
  await expect(changeVideo(target, file, plan, null, signal, vi.fn())).rejects.toThrow()
  expect((await openDocument(drive, file, signal)).plan).toEqual(plan)
})

for (const action of ['detach', 'replace', 'delete']) {
  it(action + ' checks nested, external and newly added uses before trashing', async () => {
    const { target, drive, signal, file, plan, video } = await setup()
    const { file: other } = await saveLocal(target, { ...plan, title: 'Second' }, undefined, signal, vi.fn())
    const folder = drive.seedFolder(target.breakdowns.id, 'Workshop', true)
    other.parents = [drive.seedFolder(folder.id, 'Day two', true).id]
    if (action === 'delete') await deleteDocument(drive, file, signal)
    else await changeVideo(target, file, plan, action === 'detach' ? null : replacement, signal, vi.fn())
    const known = new Map([[other.id, other]])
    const ask = vi.fn(async () => true)
    const check = () => offerVideoTrash(target, async () => known, video, signal, ask)
    known.clear()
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
    await expect(check()).rejects.toThrow('moving the video')
    expect(video.trashed).toBeFalsy()
    drive.writable = true
    await check()
    expect(video.trashed).toBe(true)
    if (action === 'detach') {
      const detached = await openDocument(drive, file, signal)
      const restored = await changeVideo(target, file, detached.plan, clip, signal, vi.fn())
      expect(restored.plan.video).not.toEqual(plan.video)
    }
  })
}

it.each(['unowned', 'denied', 'incomplete', 'missing folder', 'damaged', 'not video'])('keeps video without prompting on %s', async fault => {
  const { target, drive, signal, file, video } = await setup()
  await deleteDocument(drive, file, signal)
  if (fault === 'unowned') video.ownedByMe = false
  if (fault === 'denied') video.capabilities!.canTrash = false
  if (fault === 'incomplete') drive.incompleteSearch = true
  if (fault === 'missing folder') drive.getErrors.set(target.breakdowns.id, new DriveError('Missing'))
  if (fault === 'damaged') drive.files.push({ id: 'bad', parents: [target.breakdowns.id], name: 'bad.breakdown', mimeType: 'application/json' })
  if (fault === 'not video') video.mimeType = 'application/pdf'
  const ask = vi.fn(async () => true)
  const result = offerVideoTrash(target, async () => new Map(), video, signal, ask)
  if (['incomplete', 'missing folder', 'damaged'].includes(fault)) await expect(result).rejects.toThrow()
  else await result
  expect(ask).not.toHaveBeenCalled()
  expect(video.trashed).toBeFalsy()
})

it('replaces a Drive video with a YouTube link the document can be read back with', async () => {
  const { target, drive, signal, file, plan } = await setup()
  const link = { kind: 'youtube' as const, url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' }
  const saved = await changeVideo(target, file, plan, link, signal, vi.fn())
  expect((await openDocument(drive, saved.file, signal)).plan).toEqual({ ...plan, video: link, updatedAt: expect.any(Number) })
})

it('stops before a replacement write if a different revision arrives during upload', async () => {
  const { target, drive, signal, plan, file } = await setup()
  const snapshot = structuredClone(file)
  const upload = drive.upload.bind(drive)
  const writes = vi.spyOn(drive, 'upload').mockImplementationOnce(async (...args) => {
    const result = await upload(...args)
    file.sha256Checksum = 'another-revision'
    return result
  })
  await expect(changeVideo(target, snapshot, plan, replacement, signal, vi.fn())).rejects.toThrow('changed')
  expect(writes).toHaveBeenCalledOnce()
  expect(writes.mock.calls[0][0].data.type).toBe('video/mp4')
})

it.each(['rename', 'revoke', 'abort'])('does not trash after a %s while confirmation is open', async change => {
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
})

it('refuses oversized uploads and Drive selections before hashing or changing a Breakdown', async () => {
  const { target, drive, signal, file, plan, video } = await setup()
  const upload = vi.spyOn(drive, 'upload')
  const large = new File(['clip'], 'large.mp4', { type: 'video/mp4' })
  Object.defineProperty(large, 'size', { value: 250_000_001 })
  const read = vi.spyOn(large, 'arrayBuffer')
  const local = { ...plan, video: { kind: 'local' as const, fileName: large.name } }
  await expect(saveLocal(target, local, large, signal, vi.fn())).rejects.toThrow('250 MB')
  video.size = '250000001'
  for (const choice of [large, video]) {
    await expect(changeVideo(target, file, plan, choice, signal, vi.fn())).rejects.toThrow('250 MB')
  }
  expect(read).not.toHaveBeenCalled()
  expect(upload).not.toHaveBeenCalled()
  expect((await openDocument(drive, file, signal)).plan).toEqual(plan)
})

it('keeps a video that only a Breakdown shared with me uses, even before this browser listed it', async () => {
  const { target, drive, signal, file, plan, video } = await setup()
  const { file: other } = await saveLocal(target, { ...plan, title: 'Teacher' }, undefined, signal, vi.fn())
  other.ownedByMe = false
  other.parents = undefined
  await deleteDocument(drive, file, signal)
  const ask = vi.fn(async () => true)
  const check = () => offerVideoTrash(target, async () => new Map(), video, signal, ask)
  await check()
  // Without the whole list, no one can say the video is unused.
  drive.sharedListError = new DriveError('Try again')
  await expect(check()).rejects.toThrow('Try again')
  drive.sharedListError = undefined
  drive.sharedListIncomplete = true
  await expect(check()).rejects.toThrow('incomplete')
  drive.sharedListIncomplete = false
  expect(ask).not.toHaveBeenCalled()
  // It can also appear while the question is on screen.
  drive.unlisted.add(other.id)
  ask.mockImplementationOnce(async () => { drive.unlisted.clear(); return true })
  await expect(check()).rejects.toThrow('changed')
  expect(video.trashed).toBeFalsy()
})
