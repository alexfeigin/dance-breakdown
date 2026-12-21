import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { driveSession } from '../../composables/drive'
import { discoverWorkspace, DriveError } from '../drive'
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

it('finds later pages and reuses IDs after renames, duplicates and account switches', async () => {
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  await a.createFolder('root', 'Other')
  const existing = await a.createFolder('root', 'Dance Breakdown')
  const first = await discover(a)
  expect(first.root.id).toBe(existing.id)
  existing.name = 'Renamed'
  await a.createFolder('root', 'Dance Breakdown')
  await a.createFolder(first.root.id, 'Videos')
  expect((await discover(b)).root.id).not.toBe(existing.id)
  expect(await discover(a)).toEqual(first)
  expect(a.files).toHaveLength(6)
  expect(b.files).toHaveLength(3)
})

it('stops on ambiguity across pages without writing', async () => {
  const a = new FakeDrive('a')
  await a.createFolder('root', 'Dance Breakdown')
  await a.createFolder('root', 'Dance Breakdown')
  await expect(discover(a)).rejects.toThrow('Multiple folders')
  expect(a.files).toHaveLength(2)
})

it('retries after a partial failure without creating duplicates', async () => {
  const a = new FakeDrive('a')
  const create = a.createFolder.bind(a)
  vi.spyOn(a, 'createFolder').mockImplementationOnce(async (parent, name) => {
    await create(parent, name)
    throw Error('Lost response')
  })
  await expect(discover(a)).rejects.toThrow()
  a.writable = false
  await expect(discover(a)).rejects.toThrow('Permission denied')
  a.writable = true
  await discover(a)
  expect(a.files).toHaveLength(3)
})

const grant = async () => ({ access_token: 'test', expires_in: 10 })
it('ignores late account results and clears the previous workspace on denial or expiry', async () => {
  vi.useFakeTimers()
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  let finish!: (account: { permissionId: string }) => void
  const delayed = new Promise<{ permissionId: string }>(resolve => { finish = resolve })
  vi.spyOn(a, 'account').mockReturnValueOnce(delayed)
  const login = vi.fn(grant)
  const session = driveSession(login, vi.fn(() => b).mockReturnValueOnce(a))
  const late = session.connect()
  await vi.advanceTimersByTimeAsync(1)
  await session.connect()
  finish({ permissionId: 'a' })
  await late
  expect(session.workspace.value?.account.permissionId).toBe('b')
  expect(a.files).toHaveLength(0)
  login.mockRejectedValueOnce(new DriveError('Denied'))
  const switching = session.connect()
  expect(session.workspace.value).toBeUndefined()
  await switching
  expect(session.error.value).toBe('Denied')
  await session.connect()
  await vi.advanceTimersByTimeAsync(10000)
  expect(session.workspace.value).toBeUndefined()
  expect(session.error.value).toContain('expired')
})

it('reports missing configuration without opening a popup', async () => {
  vi.stubEnv('VITE_DRIVE_CLIENT', '')
  try {
    const session = driveSession()
    await session.connect()
    expect(session.error.value).toContain('not configured')
  } finally {
    vi.unstubAllEnvs()
  }
})

it.each(['denied', 'blocked'])('handles a %s Google popup before calling Drive', async outcome => {
  vi.stubEnv('VITE_DRIVE_CLIENT', 'test-client')
  const api = vi.fn()
  vi.stubGlobal('window', { google: { accounts: { oauth2: {
    initTokenClient: (options: { callback: (value: object) => void; error_callback: () => void }) => ({
      requestAccessToken() {
        if (outcome === 'denied') options.callback({ error: 'access_denied' })
        else options.error_callback()
      },
    }),
  } } } })
  try {
    const session = driveSession(undefined, api)
    await session.connect()
    expect(session.error.value).toContain(outcome)
    expect(api).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('shows only the selected account’s files on A → B → A', async () => {
  const a = new FakeDrive('a')
  const b = new FakeDrive('b')
  const first = await discover(a)
  for (const name of ['Lesson', 'Practice']) {
    a.files.push({ id: name, name, mimeType: 'application/json', parents: [first.breakdowns.id] })
  }
  const api = vi.fn(() => a).mockReturnValueOnce(a).mockReturnValueOnce(b)
  const session = driveSession(grant, api)
  await session.connect()
  expect(session.workspace.value?.files.map(f => f.name)).toEqual(['Lesson', 'Practice'])
  await session.connect()
  expect(session.workspace.value?.files).toEqual([])
  await session.connect()
  expect(session.workspace.value?.root.id).toBe(first.root.id)
  expect(session.workspace.value?.files).toHaveLength(2)
  session.disconnect()
})
