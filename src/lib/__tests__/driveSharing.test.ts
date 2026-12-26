import { expect, it, vi } from 'vitest'
import { changeRole, share } from '../driveSharing'
import { moveItem } from '../driveLibrary'
import { type DriveFile } from '../drive'
import { FakeDrive } from './fakeDrive'

const email = 'dancer@example.test'
const viewer = { id: 'dancer', role: 'reader', type: 'user', emailAddress: email }
function setup() {
  const drive = new FakeDrive('teacher')
  const file = (id: string): DriveFile => ({ id, name: id, ownedByMe: true, capabilities: { canShare: true }, mimeType: 'video/mp4' })
  const doc = file('doc')
  const video = file('video')
  drive.files.push(doc, video)
  const controller = new AbortController()
  const write = vi.spyOn(drive, 'changePermission')
  return { drive, doc, video, controller, signal: controller.signal, write }
}

it('keeps stronger rights and changes or revokes a single file only', async () => {
  const { drive, doc, video, signal, write } = setup()
  drive.grants.set(video.id, [{ ...viewer, role: 'writer' }])
  drive.grants.set(doc.id, [viewer])
  await share(drive, doc, video, email.toUpperCase(), 'writer', signal)
  await share(drive, doc, video, email, 'reader', signal)
  expect(write).toHaveBeenCalledTimes(1)
  const editor = (await drive.permissions(doc))[0]
  expect(editor.role).toBe('writer')
  await changeRole(drive, doc, editor, 'reader', signal)
  await changeRole(drive, doc, viewer, undefined, signal)
  expect(await drive.permissions(doc)).toEqual([])
  expect(await drive.permissions(video)).toEqual([{ ...viewer, role: 'writer' }])

  // Access that comes from a folder is the folder's, so it isn't changed here.
  drive.grants.set(doc.id, [{ ...viewer, permissionDetails: [{ inherited: true, role: 'reader' }] }])
  for (const role of ['writer', undefined] as const) await expect(changeRole(drive, doc, viewer, role, signal)).rejects.toThrow('changed')
})

it('reports the denied second grant and retries only missing work', async () => {
  const { drive, doc, video, signal, write } = setup()
  drive.deniedShares.add(video.id)
  expect(await share(drive, doc, video, email, 'writer', signal))
    .toEqual({ text: expect.stringMatching(/Editor granted.*Video: Access unconfirmed/), done: 'unsure' })
  drive.deniedShares.clear()
  await share(drive, doc, video, email, 'writer', signal)
  expect(write.mock.calls.map(([file]) => file.id)).toEqual(['doc', 'video', 'video'])
  expect(await drive.permissions(video)).toMatchObject([{ role: 'reader' }])
})

it('does not silently fall back to document only or share after a failed read or expired grant', async () => {
  const { drive, doc, video, signal, write, controller } = setup()
  const both = async () => (await share(drive, doc, video, email, 'reader', signal)).text
  video.capabilities = {}
  await expect(both()).resolves.toContain('No change attempted')
  video.capabilities.canShare = true
  vi.spyOn(drive, 'permissions').mockRejectedValueOnce(new Error('Unavailable'))
  await expect(both()).resolves.toContain('No change attempted')
  controller.abort()
  await expect(both()).rejects.toThrow()
  expect(write).not.toHaveBeenCalled()
})

it('restores only lost inherited roles after a move and reports unsafe copies', async () => {
  const { drive, video, signal, write } = setup()
  const root = drive.seedFolder('root', 'Videos', true)
  const folder = drive.seedFolder(root.id, 'Workshop', true)
  folder.shared = true
  video.parents = [folder.id]
  const temporary = { ...viewer, id: 'guest', emailAddress: 'guest@example.test', expirationTime: '2030' }
  drive.grants.set(folder.id, [viewer, temporary, { ...viewer, id: 'excluded' }])
  drive.grants.set(video.id, [viewer, temporary])
  const move = drive.update.bind(drive)
  vi.spyOn(drive, 'update').mockImplementation(async (...args) => {
    const result = await move(...args)
    drive.grants.delete(video.id)
    return result
  })
  const report = vi.fn()
  await moveItem(drive, [root, folder], video, [root], signal, report)
  expect(video.parents).toEqual([root.id])
  expect(report).toHaveBeenCalledWith(expect.stringContaining('guest@example.test'))
  expect(write).toHaveBeenCalledOnce()
  expect(await drive.permissions(video)).toMatchObject([{ emailAddress: email, role: 'reader' }])
})

it('reads back an uncertain first grant and preserves stronger video access under a Gmail alias', async () => {
  const { drive, doc, video, signal, write } = setup()
  const address = 'test.person+class@gmail.com'
  drive.grants.set(video.id, [{ ...viewer, emailAddress: 'testperson@gmail.com', role: 'writer' }])
  write.mockImplementationOnce(async () => {
    drive.grants.set(doc.id, [{ ...viewer, emailAddress: 'testperson@gmail.com' }])
    throw new Error('Response lost')
  })
  expect((await share(drive, doc, video, address, 'reader', signal)).text).toContain('unconfirmed')
  expect(await share(drive, doc, video, address, 'reader', signal))
    .toEqual({ text: expect.stringContaining('Video: Existing access kept'), done: 'all' })
  expect(write).toHaveBeenCalledOnce()
})

it('never attempts the video when a new document grant stays absent', async () => {
  const { drive, doc, video, signal, write } = setup()
  vi.spyOn(drive, 'permissions').mockResolvedValue([])
  expect((await share(drive, doc, video, email, 'reader', signal)).text).toContain('Video: No change attempted')
  expect(write.mock.calls.map(([file]) => file.id)).toEqual([doc.id])
})
