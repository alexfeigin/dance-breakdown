import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { discoverWorkspace, type DriveFile } from '../drive/drive'
import { DriveError } from '../drive/driveErrors'
import { beginDocument, createDocument, newDocument, type ConfirmShared } from '../drive/driveCreate'
import { FakeDrive } from './fakeDrive'
import { fakeStorage } from './fakeKv'

beforeEach(() => { fakeStorage() })
afterEach(() => { vi.unstubAllGlobals() })

async function connect(drive = new FakeDrive(crypto.randomUUID())) {
  const controller = new AbortController()
  const { signal } = controller
  const workspace = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  const documents = () => drive.files.filter(file => file.name.endsWith('.breakdown') && !file.trashed)
  return { ...workspace, drive, controller, signal, documents }
}
/** Choose Create and enter a title. `save` is what leaving the title does. */
async function begin(target: Awaited<ReturnType<typeof connect>>, path: DriveFile[]) {
  const id = (await beginDocument(target, path, async () => true))!
  const { doc, breakdown } = newDocument(target.account.permissionId, id)!
  breakdown.title = 'Sugar push'
  return { id, save: (confirm: ConfirmShared) => createDocument(target, doc, breakdown, confirm, hash => { doc.hashes.push(hash) }) }
}

it('creates nothing without a yes when the folder was shared since the start', async () => {
  const target = await connect()
  // The question at the start is also about the folders around it, and about someone else's folder.
  const outer = target.drive.seedFolder(target.breakdowns.id, 'Outer', true)
  const inner = target.drive.seedFolder(outer.id, 'Inner', true)
  const refuse = vi.fn(async () => false)
  for (const change of [{ shared: true }, { shared: false, ownedByMe: false, capabilities: { canAddChildren: true } }]) {
    Object.assign(outer, change)
    expect(await beginDocument(target, [target.breakdowns, outer, inner], refuse)).toBeUndefined()
    expect(refuse).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'Outer' }))
  }
  expect(refuse).toHaveBeenCalledTimes(2)

  const { save } = await begin(target, [target.breakdowns])
  target.breakdowns.shared = true
  const confirm = vi.fn(async () => false)
  expect(await save(confirm)).toBeUndefined()
  expect(target.documents()).toEqual([])
  confirm.mockResolvedValue(true)
  expect(await save(confirm)).toMatchObject({ exposed: false })
  expect(target.documents()).toHaveLength(1)

  // A folder that is no longer where it was, or closed to this account, takes nothing either.
  const folder = target.drive.seedFolder(target.breakdowns.id, 'Lessons', true)
  const second = await begin(target, [target.breakdowns, folder])
  folder.parents = ['elsewhere']
  await expect(second.save(confirm)).rejects.toThrow('moved')
  folder.parents = [target.breakdowns.id]
  folder.capabilities = {}
  await expect(second.save(confirm)).rejects.toThrow('can’t add')
  expect(target.documents()).toHaveLength(1)

  // Nor does anything while it isn't known whether an earlier try arrived.
  folder.capabilities = { canAddChildren: true }
  const upload = vi.spyOn(target.drive, 'upload').mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await expect(second.save(confirm)).rejects.toThrow('fetch')
  target.drive.getErrors.set(second.id, new DriveError('Limit'))
  await expect(second.save(confirm)).rejects.toThrow('Limit')
  expect(upload).toHaveBeenCalledTimes(1)
})
