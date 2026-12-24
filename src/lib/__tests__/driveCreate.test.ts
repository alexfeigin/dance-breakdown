import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { discoverWorkspace, DriveError, type DriveFile } from '../drive'
import { beginDocument, createDocument, finishDocument, hasInput, newDocument, type ConfirmShared } from '../driveCreate'
import { openDocument, saveEdits, saveLocal } from '../driveDocuments'
import { newDrafts, takeDraft } from '../driveDraft'
import { makeBreakdown, makePattern } from '../seed'
import type { DriveReference } from '../types'
import { FakeDrive } from './fakeDrive'
import { fakeStorage } from './fakeKv'

beforeEach(() => { fakeStorage() })
afterEach(() => { vi.unstubAllGlobals() })
const never = () => Promise.reject(new Error('No notice expected'))

async function connect(drive = new FakeDrive(crypto.randomUUID())) {
  const controller = new AbortController()
  const { signal } = controller
  const workspace = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const documents = () => drive.files.filter(file => file.name.endsWith('.breakdown') && !file.trashed)
  return { ...workspace, drive, controller, signal, documents }
}
type Target = Awaited<ReturnType<typeof connect>>
/** Choose Create and enter a title. `save` is what leaving the title does. */
async function begin(target: Target, path: DriveFile[], confirm: ConfirmShared = never, video?: DriveReference) {
  const id = await beginDocument(target, path, confirm, video)
  if (!id) return
  const { doc, plan } = newDocument(target.account.permissionId, id)!
  plan.title = 'Sugar push'
  return { id, doc, plan, save: (confirm: ConfirmShared = never, on = target) =>
    createDocument(on, doc, plan, confirm, hash => { doc.hashes.push(hash) }) }
}
/** Drive takes the document, or not, and its answer is lost. */
function loseAnswer(drive: FakeDrive, landed = true) {
  const { upload } = drive
  return vi.spyOn(drive, 'upload').mockImplementationOnce(async (...args) => {
    if (landed) await upload.apply(drive, args)
    throw new TypeError('Failed to fetch')
  })
}

describe('Create in Drive', () => {
  it('creates nothing until it is saved, then one private document named by its title', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    const upload = vi.spyOn(target.drive, 'upload')
    const begun = (await begin(target, [target.breakdowns, folder]))!
    expect(upload).not.toHaveBeenCalled()
    expect(target.documents()).toEqual([])
    const created = (await begun.save())!
    expect(created.file).toMatchObject({ id: begun.id, name: 'Sugar push.breakdown', parents: [folder.id], shared: false })
    expect(created).toMatchObject({ exposed: false })
    expect(created.path.map(part => part.id)).toEqual([target.breakdowns.id, folder.id])
    expect((await openDocument(target.drive, created.file, target.signal)).plan).toEqual(begun.plan)
    expect((await begin(target, [target.breakdowns, folder]))!.id).not.toBe(begun.id)
  })

  it('is only new for its own account, and until Drive has it', async () => {
    const [mine, theirs] = [await connect(), await connect()]
    const { id } = (await begin(mine, [mine.breakdowns]))!
    expect(newDocument(theirs.account.permissionId, id)).toBeUndefined()
    finishDocument(mine.account.permissionId, id)
    expect(newDocument(mine.account.permissionId, id)).toBeUndefined()
  })

  it('is found again from its draft, after the page is gone', async () => {
    const target = await connect()
    const { permissionId } = target.account
    const { id, doc, plan } = (await begin(target, [target.breakdowns]))!
    const draft = takeDraft(permissionId, id, 'lease')
    draft.create = doc
    draft.replace(plan)
    finishDocument(permissionId, id)
    expect(newDocument(permissionId, id)!.doc).toEqual(doc)
    expect(newDrafts(permissionId)).toEqual([{ title: 'Sugar push', doc }])
    expect(newDrafts('other')).toEqual([])
    // A draft of a document that Drive has isn't new.
    draft.create = undefined
    draft.replace(plan)
    expect(newDocument(permissionId, id)).toBeUndefined()
    expect(newDrafts(permissionId)).toEqual([])
  })

  it('counts everything the user can enter as input, but not what it began with', async () => {
    const target = await connect()
    const { doc } = (await begin(target, [target.breakdowns]))!
    const input = (change: object, of = doc) => hasInput(makeBreakdown({ title: 'New Breakdown', ...change }), of)
    expect([{}, { title: ' ' }, { title: 'New breakdown' }, { description: ' ' }].map(change => input(change))).toEqual(Array(4).fill(false))
    const video = { kind: 'drive' as const, id: 'one' }
    expect([{ title: 'A' }, { description: 'A' }, { song: 'A' }, { bpm: 90 }, { patterns: [makePattern()] }, { video }]
      .map(change => input(change))).toEqual(Array(6).fill(true))
    expect([input({ video }, { ...doc, video: 'one' }), input({}, { ...doc, video: 'one' })]).toEqual([false, true])
  })

  it.each([true, false])('continues with the same document after a lost answer, also after reconnecting (landed: %s)', async landed => {
    const target = await connect()
    const upload = loseAnswer(target.drive, landed)
    const begun = (await begin(target, [target.breakdowns]))!
    await expect(begun.save()).rejects.toThrow('fetch')
    target.controller.abort()
    const again = await connect(target.drive)
    // Typed since. What landed is reported as it is, so that the caller saves the rest.
    const sent = structuredClone(begun.plan)
    begun.plan.title = 'Whip'
    const created = (await begun.save(never, again))!
    expect(created.file).toMatchObject({ id: begun.id, name: landed ? 'Sugar push.breakdown' : 'Whip.breakdown' })
    expect(created.plan).toEqual(landed ? sent : begun.plan)
    expect(created.changed).toBeFalsy()
    expect(again.documents()).toHaveLength(1)
    expect(upload).toHaveBeenCalledTimes(landed ? 1 : 2)
  })

  it('writes nothing while an earlier document can’t be checked, then continues', async () => {
    const target = await connect()
    const upload = loseAnswer(target.drive)
    const begun = (await begin(target, [target.breakdowns]))!
    await expect(begun.save()).rejects.toThrow('fetch')
    target.drive.getErrors.set(begun.id, new DriveError('Limit'))
    await expect(begun.save()).rejects.toThrow('Limit')
    target.drive.getErrors.clear()
    const [file] = target.documents()
    const hash = file.sha256Checksum
    file.sha256Checksum = undefined
    await expect(begun.save()).rejects.toThrow('can’t confirm')
    expect(upload).toHaveBeenCalledTimes(1)
    file.sha256Checksum = hash
    expect((await begun.save())!.file.id).toBe(begun.id)
  })

  it('says when the earlier document was edited meanwhile, and leaves it alone', async () => {
    const target = await connect()
    const { drive, signal } = target
    loseAnswer(drive)
    const begun = (await begin(target, [target.breakdowns]))!
    await expect(begun.save()).rejects.toThrow('fetch')
    const [first] = target.documents()
    await saveEdits(drive, first, { ...(await openDocument(drive, first, signal)).plan, title: 'Theirs' }, signal)
    expect(await begun.save()).toMatchObject({ changed: true, plan: { title: 'Theirs' } })
    first.trashed = true
    await expect(begun.save()).rejects.toThrow('Trashed')
    expect(drive.files.filter(file => file.name.endsWith('.breakdown'))).toHaveLength(1)
  })

  it.each([
    ['the open folder', 1, 'Lessons'], ['a folder around it', 0, 'Breakdowns'],
  ])('asks at the start when %s is shared, and only once', async (_, at, name) => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    const path = [target.breakdowns, folder]
    // Shared after the library was shown.
    target.drive.files.find(file => file.id === path[at].id)!.shared = true
    const reserve = vi.spyOn(target.drive, 'reserve')
    const confirm = vi.fn(async () => false)
    expect(await begin(target, path, confirm)).toBeUndefined()
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name }))
    expect(reserve).not.toHaveBeenCalled()
    confirm.mockResolvedValue(true)
    const begun = (await begin(target, path, confirm))!
    expect(target.documents()).toEqual([])
    expect((await begun.save())!).toMatchObject({ file: { parents: [folder.id] }, exposed: false })
  })

  it('asks for someone else’s folder too', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Theirs', false)
    folder.capabilities = { canAddChildren: true }
    const confirm = vi.fn(async () => false)
    await begin(target, [target.breakdowns, folder], confirm)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('asks before the save when the folder was shared since the start, and creates nothing without a yes', async () => {
    const target = await connect()
    const begun = (await begin(target, [target.breakdowns]))!
    target.breakdowns.shared = true
    const confirm = vi.fn(async () => false)
    expect(await begun.save(confirm)).toBeUndefined()
    expect(target.documents()).toEqual([])
    confirm.mockResolvedValue(true)
    expect(await begun.save(confirm)).toMatchObject({ exposed: false })
  })

  it('checks the folder again before the save', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    const upload = vi.spyOn(target.drive, 'upload')
    const begun = (await begin(target, [target.breakdowns, folder]))!
    folder.parents = ['elsewhere']
    await expect(begun.save()).rejects.toThrow('moved')
    folder.parents = [target.breakdowns.id]
    folder.capabilities = {}
    await expect(begun.save()).rejects.toThrow('can’t add')
    target.drive.files = target.drive.files.filter(file => file !== folder)
    await expect(begun.save()).rejects.toThrow('“Lessons” is missing')
    expect(upload).not.toHaveBeenCalled()
  })

  it('says so when the folder is shared between the last check and the upload', async () => {
    const target = await connect()
    const { upload } = target.drive
    vi.spyOn(target.drive, 'upload').mockImplementationOnce((...args) => {
      target.breakdowns.shared = true
      return upload.apply(target.drive, args)
    })
    expect((await (await begin(target, [target.breakdowns]))!.save())!.exposed).toBe(true)
  })

  it('reports an earlier document that others can see by now, unless the user had agreed', async () => {
    const target = await connect()
    const confirm = vi.fn(async () => true)
    for (const agreed of [false, true]) {
      target.breakdowns.shared = agreed
      const begun = (await begin(target, [target.breakdowns], confirm))!
      loseAnswer(target.drive)
      await expect(begun.save()).rejects.toThrow('fetch')
      target.drive.files.find(file => file.id === begun.id)!.shared = true
      expect(await begun.save()).toMatchObject({ exposed: !agreed })
    }
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('asks again when the open folder is shared while the notice names one around it', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    target.breakdowns.shared = true
    const names: string[] = []
    await begin(target, [target.breakdowns, folder], async ({ name }) => {
      names.push(name)
      folder.shared = true
      return true
    })
    expect(names).toEqual(['Breakdowns', 'Lessons'])
  })

  async function withVideo() {
    const target = await connect()
    const video = await target.drive.upload({
      id: 'one', create: { parent: target.videos.id, name: 'one.mp4' }, data: new Blob(['one'], { type: 'video/mp4' }),
    }, target.signal)
    return { target, path: [target.breakdowns], video }
  }

  it('references the given Video from its only write', async () => {
    const { target, path, video } = await withVideo()
    video.resourceKey = 'key'
    const upload = vi.spyOn(target.drive, 'upload')
    const begun = (await begin(target, path, never, video))!
    expect(hasInput({ ...begun.plan, title: 'New Breakdown' }, begun.doc)).toBe(false)
    const { file } = (await begun.save())!
    expect(upload).toHaveBeenCalledTimes(1)
    expect((await openDocument(target.drive, file, target.signal)).plan.video).toEqual({ kind: 'drive', id: 'one', resourceKey: 'key' })
  })

  it('keeps the Video’s key when Drive leaves it out', async () => {
    const { target, path, video } = await withVideo()
    const { metadata } = target.drive
    vi.spyOn(target.drive, 'metadata').mockImplementation(ref => metadata.call(target.drive, ref.id === 'one' ? { id: 'one' } : ref))
    expect((await begin(target, path, never, { id: video.id, resourceKey: 'key' }))!.plan.video).toMatchObject({ resourceKey: 'key' })
  })

  it.each([
    ['trashed', { trashed: true }, 'Trashed'], ['too large', { size: '300000000' }, 'exceeds the 250 MB limit'],
    ['not downloadable', { capabilities: { canDownload: false } }, 'no longer lets you download “one.mp4”'],
  ])('doesn’t begin with a Video that is %s by now', async (_, change, message) => {
    const { target, path, video } = await withVideo()
    const listed = { ...video }
    Object.assign(video, change)
    await expect(begin(target, path, never, listed)).rejects.toThrow(message)
  })

  it('leaves Save to Google Drive refusing a shared folder', async () => {
    const target = await connect()
    target.breakdowns.shared = true
    await expect(saveLocal(target, makeBreakdown(), undefined, target.signal, vi.fn())).rejects.toThrow('private')
    expect(target.documents()).toHaveLength(0)
  })
})
