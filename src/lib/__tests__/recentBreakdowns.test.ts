import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/driveSession'
import { MissingFile } from '../drive/driveErrors'
import { FakeDrive } from './fakeDrive'
import { fakeStorage } from './fakeKv'
import { views } from './fakeViews'

vi.mock('idb-keyval', () => import('./fakeViews'))

const signal = new AbortController().signal
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => [from, to] })
  fakeStorage()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const day = (n: number) => new Date(Date.UTC(2026, 0, n)).toISOString()
async function add(drive: FakeDrive, id: string, viewed: string) {
  await drive.upload({ id, create: { parent: 'elsewhere', name: id + '.breakdown' }, data: new Blob(['{}'], { type: 'application/json' }) }, signal)
  drive.views.set(id, viewed)
}

it('Recent drops what Drive no longer finds and keeps what could not be checked', async () => {
  const drive = new FakeDrive('me')
  for (const id of ['gone', 'trashed', 'denied', 'kept']) await add(drive, id, day(1))
  const session = createDriveSession(async () => ({ access_token: 'me', expires_in: 3600 }), () => drive)
  await session.connect()
  const ids = () => session.workspace.value!.recent.value.map(file => file.id)
  const refresh = () => session.workspace.value!.refreshRecent(signal)
  await refresh()
  expect(ids()).toHaveLength(4)
  const listed = await drive.listViewed()
  // The list still holds all of them.
  drive.listViewed = async () => ({ ...listed, nextPageToken: undefined, files: drive.files.map(file => ({ ...file, viewedByMeTime: day(1) })) })
  const all = [...drive.files]
  drive.getErrors.set('gone', new MissingFile('404'))
  all.find(file => file.id === 'trashed')!.trashed = true
  all.find(file => file.id === 'denied')!.capabilities = { canDownload: false }
  await vi.advanceTimersByTimeAsync(5)
  await refresh()
  await vi.advanceTimersByTimeAsync(1)
  expect(ids()).toEqual(['kept'])
  expect([...views.keys()].filter(key => key.includes('/recent/'))).toEqual(['me/recent/kept'])

  // One check fails without an answer about the file.
  await add(drive, 'unclear', day(2))
  drive.getErrors.set('unclear', new TypeError('Failed to fetch') as never)
  drive.getErrors.set('kept', new MissingFile('404'))
  await expect(refresh()).rejects.toThrow('Failed to fetch')
  expect(ids()).toEqual(['unclear'])
})
