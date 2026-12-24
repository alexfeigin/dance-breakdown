import { expect, it, vi } from 'vitest'
import { changeRole, share } from '../driveSharing'
import { moveItem } from '../driveLibrary'
import { googleDrive, type DriveFile } from '../drive'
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
})

it('reports the denied second grant and retries only missing work', async () => {
  const { drive, doc, video, signal, write } = setup()
  drive.deniedShares.add(video.id)
  expect(await share(drive, doc, video, email, 'writer', signal))
    .toEqual({ text: expect.stringMatching(/Editor granted.*Video: Access unconfirmed/), complete: false })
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

it('paginates permissions with the correct resource key and suppresses notifications', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ permissions: [viewer], nextPageToken: 'second' }))
    .mockResolvedValueOnce(Response.json({ permissions: [] })).mockResolvedValueOnce(new Response())
  vi.stubGlobal('fetch', fetch)
  try {
    const signal = new AbortController().signal
    const drive = googleDrive('test', signal)
    const ref = { id: 'video', resourceKey: 'key' }
    expect(await drive.permissions(ref, signal)).toEqual([viewer])
    await drive.changePermission(ref, { create: viewer }, signal)
    expect(fetch.mock.calls[1][0]).toContain('pageToken=second')
    expect(fetch.mock.calls[2][0]).toContain('sendNotificationEmail=false')
    for (const [, init] of fetch.mock.calls) expect(init.headers.get('X-Goog-Drive-Resource-Keys')).toBe('video/key')
  } finally { vi.unstubAllGlobals() }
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
    .toEqual({ text: expect.stringContaining('Video: Existing access kept'), complete: true })
  expect(write).toHaveBeenCalledOnce()
})

it('reports a rejected silent invitation without retry advice or a video grant', async () => {
  const { doc, video, signal } = setup()
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'POST') return Response.json({
      error: { message: 'Sorry, you cannot share with this recipient because they do not have a Google Account. Notify people must be checked.' },
    }, { status: 400 })
    return Response.json(url.includes('/permissions') ? { permissions: [] } : url.includes('/video?') ? video : doc)
  })
  vi.stubGlobal('fetch', fetch)
  try {
    const { text: result, complete } = await share(googleDrive('test', signal), doc, video, email, 'reader', signal)
    expect(result).toMatch(/rejected.*Google Account.*Video: No change attempted/)
    expect(complete).toBe(false)
    expect(result).not.toMatch(/unconfirmed|retry|reach your workspace/i)
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'POST')).toHaveLength(1)
  } finally { vi.unstubAllGlobals() }
})

for (const lag of ['before', 'after', 'both', 'persistent', 'nested']) {
  it('handles permission lag during a move: ' + lag, async () => {
    const { drive, video, signal, write } = setup()
    const root = drive.seedFolder('root', 'Videos', true)
    const folder = drive.seedFolder(root.id, 'Shared', true)
    folder.shared = true
    const source = [root, folder]
    if (lag === 'nested') source.push(drive.seedFolder(folder.id, 'Sub', true))
    video.parents = [source.at(-1)!.id]
    let before = 0
    let after = 0
    vi.spyOn(drive, 'permissions').mockImplementation(async file => {
      if (file.id === folder.id) return [viewer]
      if (file.id !== video.id) return []
      if (video.parents?.includes(root.id)) {
        if (lag === 'persistent' || (lag === 'after' && !after++)) return [viewer]
        return []
      }
      return lag === 'both' || (lag === 'before' && !before++) ? [] : [viewer]
    })
    const report = vi.fn()
    await moveItem(drive, source, video, [root], signal, report)
    if (lag === 'both' || lag === 'persistent') {
      expect(write).not.toHaveBeenCalled()
      expect(report).toHaveBeenCalledWith(expect.stringContaining(email))
    } else {
      expect(write).toHaveBeenCalledOnce()
      expect(write.mock.calls[0][1]).toMatchObject({ create: { emailAddress: email, role: 'reader' } })
    }
  })
}

it('rechecks a delayed document listing before sharing the video', async () => {
  const { drive, doc, video, signal, write } = setup()
  const read = drive.permissions.bind(drive)
  let docs = 0
  vi.spyOn(drive, 'permissions').mockImplementation(async ref => {
    if (ref.id === doc.id && ++docs === 2) return []
    return read(ref)
  })
  expect((await share(drive, doc, video, email, 'reader', signal)).text).toContain('Video: Viewer granted')
  expect(write).toHaveBeenCalledTimes(2)
})

it('never attempts the video when a new document grant stays absent', async () => {
  const { drive, doc, video, signal, write } = setup()
  vi.spyOn(drive, 'permissions').mockResolvedValue([])
  expect((await share(drive, doc, video, email, 'reader', signal)).text).toContain('Video: No change attempted')
  expect(write.mock.calls.map(([file]) => file.id)).toEqual([doc.id])
})

it('does not remove or edit a grant that became inherited only', async () => {
  const { drive, doc, signal, write } = setup()
  drive.grants.set(doc.id, [{ ...viewer, permissionDetails: [{ inherited: true, role: 'reader' }] }])
  await expect(changeRole(drive, doc, viewer, undefined, signal)).rejects.toThrow('changed')
  await expect(changeRole(drive, doc, viewer, 'writer', signal)).rejects.toThrow('changed')
  expect(write).not.toHaveBeenCalled()
})
