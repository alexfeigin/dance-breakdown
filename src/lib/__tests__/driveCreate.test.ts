import { describe, expect, it, vi } from 'vitest'
import { discoverWorkspace, DriveError } from '../drive'
import { createInDrive } from '../driveCreate'
import { openDocument, saveEdits, saveLocal } from '../driveDocuments'
import { makeBreakdown } from '../seed'
import { UserFacingError } from '../userFacingError'
import { FakeDrive } from './fakeDrive'

const never = () => Promise.reject(new Error('No notice expected'))

async function connect(drive = new FakeDrive(crypto.randomUUID())) {
  const controller = new AbortController()
  const { signal } = controller
  const workspace = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const documents = () => drive.files.filter(file => file.name.endsWith('.breakdown') && !file.trashed)
  return { ...workspace, drive, controller, signal, documents }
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
  it('puts a private, untitled Breakdown in the open folder without a notice', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    const created = (await createInDrive(target, [target.breakdowns, folder], never))!
    expect(created.file).toMatchObject({ parents: [folder.id], shared: false })
    expect(created.path.map(part => part.id)).toEqual([target.breakdowns.id, folder.id])
    const { plan } = await openDocument(target.drive, created.file, target.signal)
    expect(plan).toEqual(created.plan)
    expect(plan).toMatchObject({ title: 'New breakdown', patterns: [], video: null })
    await createInDrive(target, [target.breakdowns, folder], never)
    expect(target.documents()).toHaveLength(2)
  })

  it.each([true, false])('continues with the same document after a lost answer, also after reconnecting (landed: %s)', async landed => {
    const target = await connect()
    const upload = loseAnswer(target.drive, landed)
    await expect(createInDrive(target, [target.breakdowns], never)).rejects.toThrow('fetch')
    target.controller.abort()
    const { id } = upload.mock.calls[0][0]
    const again = await connect(target.drive)
    const created = (await createInDrive(again, [again.breakdowns], never))!
    expect(created.file.id).toBe(id)
    expect((await openDocument(target.drive, created.file, again.signal)).plan).toEqual(created.plan)
    expect(again.documents()).toHaveLength(1)
    // That one is finished. The next is new.
    expect((await createInDrive(again, [again.breakdowns], never))!.file.id).not.toBe(id)
  })

  it('writes nothing while an earlier document can’t be checked, then continues', async () => {
    const target = await connect()
    const upload = loseAnswer(target.drive)
    await expect(createInDrive(target, [target.breakdowns], never)).rejects.toThrow()
    const { id } = upload.mock.calls[0][0]
    target.drive.getErrors.set(id, new DriveError('Limit'))
    await expect(createInDrive(target, [target.breakdowns], never)).rejects.toThrow('Limit')
    target.drive.getErrors.clear()
    const file = target.documents()[0]
    const hash = file.sha256Checksum
    file.sha256Checksum = undefined
    await expect(createInDrive(target, [target.breakdowns], never)).rejects.toThrow('can’t confirm')
    expect(upload).toHaveBeenCalledTimes(1)
    file.sha256Checksum = hash
    expect((await createInDrive(target, [target.breakdowns], never))!.file.id).toBe(id)
  })

  it.each(['edited', 'moved', 'trashed', 'opened'])('starts a new one when the earlier document was %s meanwhile', async change => {
    const target = await connect()
    const { drive, signal } = target
    const upload = loseAnswer(drive)
    await expect(createInDrive(target, [target.breakdowns], never)).rejects.toThrow()
    const [first] = target.documents()
    if (change === 'edited') await saveEdits(drive, first, { ...(await openDocument(drive, first, signal)).plan, title: 'Mine' }, signal)
    if (change === 'moved') first.parents = [drive.seedFolder(target.breakdowns.id, 'Lessons', true).id]
    if (change === 'trashed') first.trashed = true
    if (change === 'opened') await drive.view(first, new Date().toISOString(), signal)
    const before = await drive.contents.get(first.id)!.text()
    const { file } = (await createInDrive(target, [target.breakdowns], never))!
    expect(file.id).not.toBe(first.id)
    expect(await drive.contents.get(first.id)!.text()).toBe(before)
    expect(upload.mock.calls.filter(([sent]) => sent.create)).toHaveLength(2)
  })

  it('keeps accounts and folders apart', async () => {
    const [mine, theirs] = [await connect(), await connect()]
    loseAnswer(mine.drive)
    await expect(createInDrive(mine, [mine.breakdowns], never)).rejects.toThrow()
    await createInDrive(theirs, [theirs.breakdowns], never)
    expect([mine.documents().length, theirs.documents().length]).toEqual([1, 1])
    const folder = mine.drive.seedFolder(mine.breakdowns.id, 'Lessons', true)
    expect((await createInDrive(mine, [mine.breakdowns, folder], never))!.file.parents).toEqual([folder.id])
    expect(mine.documents()).toHaveLength(2)
  })

  it('makes one document for requests that overlap', async () => {
    const target = await connect()
    const [first, second] = await Promise.all([1, 2].map(() => createInDrive(target, [target.breakdowns], never)))
    expect(first!.file.id).toBe(second!.file.id)
    expect(target.documents()).toHaveLength(1)
  })

  it('asks the page that joined last, because the first one may be gone', async () => {
    const target = await connect()
    target.breakdowns.shared = true
    const gone = vi.fn(async () => false)
    const here = vi.fn(async () => true)
    const [first, second] = await Promise.all([gone, here].map(confirm => createInDrive(target, [target.breakdowns], confirm)))
    expect(gone).not.toHaveBeenCalled()
    expect(here).toHaveBeenCalledTimes(1)
    expect(second!.file.id).toBe(first!.file.id)
  })

  it.each([
    ['the open folder', 1, 'Lessons'], ['a folder around it', 0, 'Breakdowns'],
  ])('asks first when %s is shared, and creates nothing unless the user agrees', async (_, at, name) => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    const path = [target.breakdowns, folder]
    // Shared after the library was shown.
    target.drive.files.find(file => file.id === path[at].id)!.shared = true
    const upload = vi.spyOn(target.drive, 'upload')
    const confirm = vi.fn(async () => false)
    expect(await createInDrive(target, path, confirm)).toBeUndefined()
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name }))
    expect(upload).not.toHaveBeenCalled()
    confirm.mockResolvedValue(true)
    expect((await createInDrive(target, path, confirm))!.file.parents).toEqual([folder.id])
    expect(target.documents()).toHaveLength(1)
  })

  it('asks for someone else’s folder too', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Theirs', false)
    folder.capabilities = { canAddChildren: true }
    const confirm = vi.fn(async () => false)
    await createInDrive(target, [target.breakdowns, folder], confirm)
    expect(confirm).toHaveBeenCalledTimes(1)
  })

  it('checks the folder again after the notice', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    folder.shared = true
    const upload = vi.spyOn(target.drive, 'upload')
    await expect(createInDrive(target, [target.breakdowns, folder], async () => {
      folder.parents = ['elsewhere']
      return true
    })).rejects.toThrow('moved')
    folder.parents = [target.breakdowns.id]
    folder.capabilities = {}
    await expect(createInDrive(target, [target.breakdowns, folder], async () => true)).rejects.toThrow('can’t add')
    expect(upload).not.toHaveBeenCalled()
  })

  it('says so when the folder is shared between the last check and the upload', async () => {
    const target = await connect()
    const { upload } = target.drive
    vi.spyOn(target.drive, 'upload').mockImplementationOnce((...args) => {
      target.breakdowns.shared = true
      return upload.apply(target.drive, args)
    })
    expect((await createInDrive(target, [target.breakdowns], never))!.exposed).toBe(true)
  })

  it('reports an earlier document that others can see by now, unless the user had agreed', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    const path = [target.breakdowns, folder]
    loseAnswer(target.drive)
    await expect(createInDrive(target, path, never)).rejects.toThrow('fetch')
    const [first] = target.documents()
    folder.shared = first.shared = true
    expect(await createInDrive(target, path, never)).toMatchObject({ file: { id: first.id }, exposed: true })
    // The user knows now, so this is a new one, with the notice.
    loseAnswer(target.drive)
    const confirm = vi.fn(async () => true)
    await expect(createInDrive(target, path, confirm)).rejects.toThrow('fetch')
    const second = target.documents()[1]
    expect(await createInDrive(target, path, confirm)).toMatchObject({ file: { id: second.id }, exposed: false })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(target.documents()).toHaveLength(2)
  })

  it('asks again when the open folder is shared while the notice names one around it', async () => {
    const target = await connect()
    const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
    target.breakdowns.shared = true
    const names: string[] = []
    await createInDrive(target, [target.breakdowns, folder], async ({ name }) => {
      names.push(name)
      folder.shared = true
      return true
    })
    expect(names).toEqual(['Breakdowns', 'Lessons'])
  })

  async function withVideos() {
    const target = await connect()
    const [first, second] = await Promise.all(['one', 'two'].map(name => target.drive.upload({
      id: name, create: { parent: target.videos.id, name: name + '.mp4' }, data: new Blob([name], { type: 'video/mp4' }),
    }, target.signal)))
    return { target, path: [target.breakdowns], first, second }
  }

  it('makes a Breakdown that references the given Video from its only write', async () => {
    const { target, path, first } = await withVideos()
    first.resourceKey = 'key'
    const upload = vi.spyOn(target.drive, 'upload')
    const { file } = (await createInDrive(target, path, never, first))!
    expect(upload).toHaveBeenCalledTimes(1)
    expect(file.parents).toEqual([target.breakdowns.id])
    expect((await openDocument(target.drive, file, target.signal)).plan.video).toEqual({ kind: 'drive', id: 'one', resourceKey: 'key' })
  })

  it('keeps the Video’s key when Drive leaves it out', async () => {
    const { target, path, first } = await withVideos()
    const { metadata } = target.drive
    vi.spyOn(target.drive, 'metadata').mockImplementation(ref => metadata.call(target.drive, ref.id === 'one' ? { id: 'one' } : ref))
    expect((await createInDrive(target, path, never, { id: first.id, resourceKey: 'key' }))!.plan.video).toMatchObject({ resourceKey: 'key' })
  })

  it.each([true, false])('never continues an unconfirmed Breakdown for another Video, or without one (landed: %s)', async landed => {
    const { target, path, first, second } = await withVideos()
    const upload = loseAnswer(target.drive, landed)
    await expect(createInDrive(target, path, never, first)).rejects.toThrow('fetch')
    const { id } = upload.mock.calls[0][0]
    const other = (await createInDrive(target, path, never, second))!
    const plain = (await createInDrive(target, path, never))!
    expect([other.plan.video, plain.plan.video]).toEqual([expect.objectContaining({ id: 'two' }), null])
    const again = (await createInDrive(target, path, never, first))!
    expect(again.file.id).toBe(id)
    expect((await openDocument(target.drive, again.file, target.signal)).plan.video).toMatchObject({ id: 'one' })
    expect(target.documents()).toHaveLength(3)
  })

  it('keeps overlapping requests for two Videos apart', async () => {
    const { target, path, first, second } = await withVideos()
    const created = await Promise.all([first, second].map(video => createInDrive(target, path, never, video)))
    expect(created.map(item => item!.plan.video)).toEqual([expect.objectContaining({ id: 'one' }), expect.objectContaining({ id: 'two' })])
  })

  it.each([
    ['trashed', { trashed: true }], ['not downloadable', { capabilities: { canDownload: false } }],
    ['too large', { size: '300000000' }], ['not a video', { mimeType: 'text/plain' }],
  ])('creates nothing for a Video that is %s by now', async (_, change) => {
    const { target, path, first } = await withVideos()
    const listed = { ...first }
    Object.assign(first, change)
    const upload = vi.spyOn(target.drive, 'upload')
    await expect(createInDrive(target, path, never, listed)).rejects.toThrow(UserFacingError)
    expect(upload).not.toHaveBeenCalled()
  })

  it('leaves Save to Google Drive refusing a shared folder', async () => {
    const target = await connect()
    target.breakdowns.shared = true
    await expect(saveLocal(target, makeBreakdown(), undefined, target.signal, vi.fn())).rejects.toThrow('private')
    expect(target.documents()).toHaveLength(0)
  })
})
