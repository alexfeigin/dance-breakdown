import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { discoverWorkspace, type DriveFile } from '../drive'
import { beginDocument, createDocument, newDocument, type ConfirmShared } from '../driveCreate'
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
  const { doc, plan } = newDocument(target.account.permissionId, id)!
  plan.title = 'Sugar push'
  return { save: (confirm: ConfirmShared) => createDocument(target, doc, plan, confirm, hash => { doc.hashes.push(hash) }) }
}

it('creates nothing without a yes when the folder was shared since the start', async () => {
  const target = await connect()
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
})
