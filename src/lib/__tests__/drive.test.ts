import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/driveSession'
import { discoverWorkspace } from '../drive/drive'
import { DriveError, FileUnavailable } from '../drive/driveErrors'
import { FakeDrive } from './fakeDrive'

beforeEach(() => {
  const cache = new Map()
  vi.stubGlobal('localStorage', { getItem: cache.get.bind(cache), setItem: cache.set.bind(cache) })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const discover = (drive: FakeDrive) => discoverWorkspace(drive, localStorage, new AbortController().signal)

const grant = async () => ({ access_token: 'test', expires_in: 10 })
it('ignores late account results and keeps the previous workspace on denial until expiry', async () => {
  vi.useFakeTimers()
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  let finish!: (account: { permissionId: string }) => void
  const delayed = new Promise<{ permissionId: string }>(resolve => { finish = resolve })
  vi.spyOn(a, 'account').mockReturnValueOnce(delayed)
  const login = vi.fn(grant)
  const session = createDriveSession(login, vi.fn(() => b).mockReturnValueOnce(a))
  const late = session.connect()
  await vi.advanceTimersByTimeAsync(1)
  await session.connect()
  finish({ permissionId: 'a' })
  await late
  expect(session.workspace.value?.account.permissionId).toBe('b')
  expect(a.files).toHaveLength(0)
  login.mockRejectedValueOnce(new DriveError('Denied'))
  const switching = session.connect()
  await switching
  expect(session.workspace.value?.account.permissionId).toBe('b')
  expect(session.error.value).toBe('Denied')
  await vi.advanceTimersByTimeAsync(10000)
  expect(session.workspace.value).toBeUndefined()
  expect(session.lapsed.value?.account).toBe('b')
  expect(session.error.value).toBe('')
})

it('finds or creates the workspace folders once, and nothing from uncertain answers', async () => {
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  await a.createFolder('root', 'Other')
  a.seedFolder('root', 'Dance Breakdown', false)
  const existing = await a.createFolder('root', 'Dance Breakdown')
  const first = await discover(a)
  expect(first.root.id).toBe(existing.id)
  existing.name = 'Renamed'
  await a.createFolder('root', 'Dance Breakdown')
  await a.createFolder(first.root.id, 'Videos')
  expect((await discover(b)).root.id).not.toBe(existing.id)
  expect(await discover(a)).toEqual(first)
  expect(a.files).toHaveLength(7)
  expect(b.files).toHaveLength(3)

  // An answer that is lost, or refused, leaves no second folder behind.
  const c = new FakeDrive('c')
  const create = c.createFolder.bind(c)
  vi.spyOn(c, 'createFolder').mockImplementationOnce(async (parent, name) => {
    await create(parent, name)
    throw Error('Lost response')
  })
  await expect(discover(c)).rejects.toThrow()
  c.writable = false
  await expect(discover(c)).rejects.toThrow('Permission denied')
  c.writable = true
  await discover(c)
  expect(c.files).toHaveLength(3)

  const d = new FakeDrive('d')
  d.incompleteSearch = true
  await expect(discover(d)).rejects.toThrow('incomplete')
  d.incompleteSearch = false
  d.listError = new DriveError('Expired')
  await expect(discover(d)).rejects.toThrow('Expired')
  expect(d.files).toHaveLength(0)
  d.listError = undefined
  await d.createFolder('root', 'Dance Breakdown')
  await d.createFolder('root', 'Dance Breakdown')
  await expect(discover(d)).rejects.toThrow('Multiple folders')
  expect(d.files).toHaveLength(2)
})

it('replaces a missing workspace folder only after a yes', async () => {
  for (const [reason, message] of [['denied', 'folder'], ['trashed', 'Restore'], ['transferred', 'folder']]) {
    const drive = new FakeDrive(reason)
    const { videos, root } = await discover(drive)
    if (reason === 'denied') {
      drive.getErrors.set(videos.id, new FileUnavailable('Denied'))
      videos.name = 'Unavailable'
    }
    if (reason === 'trashed') videos.trashed = true
    if (reason === 'transferred') videos.ownedByMe = false
    await expect(discover(drive), reason).rejects.toThrow(message)
    expect(drive.files).toHaveLength(3)
    const confirmed = await discoverWorkspace(drive, localStorage, new AbortController().signal, () => true)
    expect(confirmed.root.id).toBe(root.id)
    expect(confirmed.videos.id).not.toBe(videos.id)
    expect((await discover(drive)).videos.id).toBe(confirmed.videos.id)
    expect(drive.files).toHaveLength(4)
  }
})
