import { expect, it, vi } from 'vitest'
import { changeRole, share } from '../drive/driveSharing'
import { moveItem, undoMove } from '../drive/driveLibrary'
import type { DriveFile } from '../drive/drive'
import { DriveError } from '../drive/driveErrors'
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
  const moved = await moveItem(drive, [root, folder], video, [root], signal, async () => true)
  expect(video.parents).toEqual([root.id])
  expect(moved?.problem).toContain('guest@example.test')
  expect(write).toHaveBeenCalledOnce()
  expect(await drive.permissions(video)).toMatchObject([{ emailAddress: email, role: 'reader' }])
})

it('Undo takes back the access that a move added, and no other', async () => {
  const { drive, video, signal } = setup()
  const root = drive.seedFolder('root', 'Videos', true)
  const [shared, other] = ['Workshop', 'Course'].map(name => Object.assign(drive.seedFolder(root.id, name, true), { shared: true }))
  const person = (id: string, role = 'reader', details: { inherited: boolean; role: string }[] = [{ inherited: true, role }]) =>
    ({ id, type: 'user', emailAddress: id + '@example.test', role, permissionDetails: details })
  const direct = (role: string) => [{ inherited: false, role }]
  drive.grants.set(shared.id, [person('added'), person('merged'), person('changed'), person('raised', 'writer')])
  drive.grants.set(other.id, [person('course'), person('raised', 'commenter')])
  vi.spyOn(drive, 'permissions')
  // What Drive does: people come and go with the folder, and direct grants stay with the item.
  const own = new Map([['raised', 'reader'], ['friend', 'reader']])
  const show = () => {
    const inherited = drive.grants.get(video.parents![0]) ?? []
    drive.grants.set(video.id, [...new Set([...inherited.map(p => p.id), ...own.keys()])].map(id => {
      const [from, role] = [inherited.find(p => p.id === id)?.role, own.get(id)]
      const strongest = ['writer', 'commenter', 'reader'].find(item => item === from || item === role)
      return person(id, strongest, [...from ? [{ inherited: true, role: from }] : [], ...role ? direct(role) : []])
    }))
  }
  video.parents = [shared.id]
  show()
  const update = drive.update.bind(drive)
  vi.spyOn(drive, 'update').mockImplementation(async (...args) => {
    const file = await update(...args)
    if (file.parents![0] === shared.id) own.delete('merged')
    show()
    return file
  })
  vi.spyOn(drive, 'changePermission').mockImplementation(async (_file, change) => {
    const id = 'create' in change ? change.create.emailAddress!.split('@')[0] : change.id
    if (!('create' in change) && !own.has(id)) throw new DriveError('Denied')
    const role = 'create' in change ? change.create.role : change.role
    if (role) own.set(id, role)
    else own.delete(id)
    show()
    return id
  })
  const before = await drive.permissions(video)
  const moved = (await moveItem(drive, [root, shared], video, [root, other], signal, async () => true))!
  expect(moved.problem).toBeUndefined()
  expect(Object.fromEntries(own)).toEqual({ raised: 'writer', friend: 'reader', added: 'reader', merged: 'reader', changed: 'reader' })
  // Someone gives this person more in the meantime.
  own.set('changed', 'writer')
  expect((await undoMove(drive, moved, signal)).problem).toBeUndefined()
  expect(video.parents).toEqual([shared.id])
  expect(Object.fromEntries(own)).toEqual({ raised: 'reader', friend: 'reader', changed: 'writer' })
  const after = await drive.permissions(video)
  expect(after.map(p => p.id).sort()).toEqual(before.map(p => p.id).sort())

  // It isn't put where others could now see it, nor taken from where it went since.
  const again = (await moveItem(drive, [root, other], Object.assign(video, { parents: [other.id] }), [root], signal, async () => true))!
  const people = drive.grants.get(other.id)!
  for (const now of [[...people, person('newcomer')], [person('course', 'writer')]]) {
    drive.grants.set(other.id, now)
    await expect(undoMove(drive, again, signal)).rejects.toThrow('shared with more people since')
  }
  drive.grants.set(other.id, people)
  await expect(undoMove(drive, { ...again, audience: [] }, signal)).rejects.toThrow('shared with more people since')
  vi.mocked(drive.permissions).mockRejectedValueOnce(new DriveError('Unavailable'))
  await expect(undoMove(drive, again, signal)).rejects.toThrow('Could not check')
  await expect(undoMove(drive, { ...again, audience: undefined }, signal)).rejects.toThrow('Could not check')
  expect(video.parents).toEqual([root.id])
  video.parents = [shared.id]
  await expect(undoMove(drive, again, signal)).rejects.toThrow('moved again since')
  expect(video.parents).toEqual([shared.id])
})

it('a move asks only about other people, by the sharing at that moment', async () => {
  const { drive, video, signal } = setup()
  const root = drive.seedFolder('root', 'Videos', true)
  const course = Object.assign(drive.seedFolder(root.id, 'Course', true), { shared: true })
  const [first, second, open] = ['Week 1', 'Week 2', 'Open day'].map(name => Object.assign(drive.seedFolder(course.id, name, true), { shared: true }))
  for (const folder of [course, first, second]) drive.grants.set(folder.id, [viewer])
  drive.grants.set(open.id, [viewer, { id: 'all', type: 'anyone', role: 'reader' }])
  video.parents = [first.id]
  const ask = vi.fn(async () => false)
  await moveItem(drive, [root, course, first], video, [root, course, second], signal, ask)
  expect(ask).not.toHaveBeenCalled()
  expect(video.parents).toEqual([second.id])
  expect(await moveItem(drive, [root, course, second], video, [root, course, open], signal, ask)).toBeUndefined()
  expect(ask).toHaveBeenCalledOnce()
  // The same people with another role or an end date, or people that can't be read, aren't the same. Someone else's item is no exception.
  drive.grants.set(first.id, [{ ...viewer, role: 'writer' }])
  expect(await moveItem(drive, [root, course, second], video, [root, course, first], signal, ask)).toBeUndefined()
  drive.grants.set(first.id, [{ ...viewer, expirationTime: '2030' }])
  expect(await moveItem(drive, [root, course, second], video, [root, course, first], signal, ask)).toBeUndefined()
  drive.grants.set(first.id, [viewer])
  vi.spyOn(drive, 'permissions').mockRejectedValueOnce(new DriveError('Unavailable'))
  expect(await moveItem(drive, [root, course, second], video, [root, course, first], signal, ask)).toBeUndefined()
  video.ownedByMe = false
  expect(await moveItem(drive, [root, course, second], video, [root, course, open], signal, ask)).toBeUndefined()
  video.ownedByMe = true
  expect(ask).toHaveBeenCalledTimes(5)
  expect(video.parents).toEqual([second.id])

  // The folder gets shared while a question about leaving the other one is open.
  const quiet = drive.seedFolder(root.id, 'Private', true)
  ask.mockClear().mockImplementationOnce(async () => { quiet.shared = true; return true })
  expect(await moveItem(drive, [root, course, second], video, [root, quiet], signal, ask)).toBeUndefined()
  expect(ask.mock.calls).toEqual([[expect.not.stringContaining('will gain')], [expect.stringContaining('“Private” will gain')]])
  expect(video.parents).toEqual([second.id])
})

it('reads back an uncertain first grant and preserves stronger Video access under a Gmail alias', async () => {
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

it('never attempts the Video when a new document grant stays absent', async () => {
  const { drive, doc, video, signal, write } = setup()
  vi.spyOn(drive, 'permissions').mockResolvedValue([])
  expect((await share(drive, doc, video, email, 'reader', signal)).text).toContain('Video: No change attempted')
  expect(write.mock.calls.map(([file]) => file.id)).toEqual([doc.id])
})
