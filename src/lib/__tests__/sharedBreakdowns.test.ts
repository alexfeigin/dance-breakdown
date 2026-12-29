import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/driveSession'
import type { DriveFile } from '../drive/drive'
import { DriveError, AccessLost } from '../drive/driveErrors'
import { offerVideoTrash } from '../drive/driveVideoUses'
import { makeBreakdown } from '../breakdown/seed'
import { drivePrefix } from '../storageKeys'
import { exportBreakdown } from '../breakdown/transfer'
import type { Breakdown } from '../breakdown/types'
import { FakeDrive } from './fakeDrive'
import { database, views } from './fakeViews'
import { driveViews } from '../migration/__tests__/oldFormats'

vi.mock('idb-keyval', () => import('./fakeViews'))

const signal = new AbortController().signal
let sessions: ReturnType<typeof createDriveSession>[] = []
beforeEach(() => {
  const storage = new Map<string, string>()
  vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => [from, to] })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('location', { origin: 'https://example.test', pathname: '/app/' })
})
afterEach(async () => {
  await Promise.all(sessions.map(session => session.disconnect()))
  sessions = []
  vi.unstubAllGlobals()
})

async function share(drive: FakeDrive, id: string, change: Partial<DriveFile> = {}, video: Breakdown['video'] = null) {
  const data = new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title: id, video })))], { type: 'application/json' })
  const file = await drive.upload({ id, create: { parent: 'elsewhere', name: id + '.breakdown' }, data }, signal)
  return Object.assign(file, { ownedByMe: false, parents: undefined, capabilities: { canDownload: true } }, change)
}
/** A connection in a browser that remembers nothing. */
async function connect(drive: FakeDrive) {
  const session = createDriveSession(async () => ({ access_token: drive.permissionId, expires_in: 3600 }), () => drive)
  sessions.push(session)
  await session.connect()
  const workspace = session.workspace.value!
  return { workspace, ids: () => workspace.shared.value.map(file => file.id).sort(), refresh: () => workspace.refreshShared(signal) }
}

/** Two tabs on one account, a Video it owns, and a shared Breakdown using it that Drive never lists. */
async function twoTabs() {
  const drive = new FakeDrive('reader')
  const video = await drive.upload({ id: 'clip', create: { parent: 'elsewhere', name: 'clip.mp4' },
    data: new Blob(['clip'], { type: 'video/mp4' }) }, signal)
  const file = await share(drive, 'teacher', {}, { kind: 'drive', id: video.id })
  drive.unlisted.add(file.id)
  const ask = vi.fn(async () => true)
  const cleanUp = async (workspace: Awaited<ReturnType<typeof connect>>['workspace']) =>
    offerVideoTrash(workspace, workspace.references, video, signal, ask)
  return { drive, video, file, ask, cleanUp, key: 'reader/shared/teacher' }
}

it('counts a Breakdown another tab opens while the cleanup question is on screen', async () => {
  const { drive, video, file, ask, cleanUp, key } = await twoTabs()
  const a = await connect(drive)
  const b = await connect(drive)
  ask.mockImplementationOnce(async () => {
    a.workspace.opened(file)
    await vi.waitFor(() => expect(views.has(key)).toBe(true))
    return true
  })
  await expect(cleanUp(b.workspace)).rejects.toThrow('changed')
  expect(video.trashed).toBeFalsy()

  // The same holds when it is opened while Drive is still being listed.
  views.clear()
  const c = await connect(drive)
  let hear!: (change: { key: string; newValue: null }) => void
  vi.stubGlobal('addEventListener', (_: string, listener: typeof hear) => { hear = listener })
  const d = await connect(drive)
  const listShared = drive.listShared.bind(drive)
  drive.listShared = async (...args) => {
    c.workspace.opened(file)
    await vi.waitFor(() => expect(views.has(key)).toBe(true))
    return listShared(...args)
  }
  await cleanUp(d.workspace)
  database.failRead = true
  await expect(cleanUp(d.workspace)).rejects.toThrow('Blocked')
  database.failRead = false
  expect(ask).toHaveBeenCalledOnce()
  expect(video.trashed).toBeFalsy()

  // What an earlier version of the app remembered counts too, and gets a version. Its preview goes.
  const old = driveViews()
  views.clear()
  const entry = { ...old['ana/shared/feedback'] as DriveFile, id: file.id, name: file.name }
  views.set(key, entry)
  views.set('reader/document/routine', old['ana/document/routine'])
  // The first releases had only this much, and nothing lists or opens this one now.
  views.set('reader/shared/lost', { id: 'lost', resourceKey: 'key' })
  const e = await connect(drive)
  await cleanUp(e.workspace)
  await vi.waitFor(() => expect(views.get(key)).toMatchObject({ version: 1, id: file.id }))
  expect(views.get('reader/shared/lost')).toEqual({ version: 1, id: 'lost', resourceKey: 'key' })
  views.delete('reader/shared/lost')
  expect(views.has('reader/document/routine')).toBe(false)
  // One from a later version can't be read. So nobody knows what it uses, and it stays as it is.
  const later = { ...entry, version: 2 }
  views.set(key, later)
  e.workspace.opened(file)
  await expect(cleanUp(e.workspace)).rejects.toThrow('can’t be read')
  expect(views.get(key)).toEqual(later)
  expect(ask).toHaveBeenCalledOnce()
  expect(video.trashed).toBeFalsy()

  // What was still to be remembered at a Disconnect is dropped, also what another tab wrote before it heard.
  const disconnected = sessions[2].disconnect()
  c.workspace.opened(file)
  await disconnected
  await new Promise(resolve => setTimeout(resolve))
  expect([...views]).toEqual([])
  views.set(key, file)
  hear({ key: drivePrefix + 'session', newValue: null })
  await vi.waitFor(() => expect([...views]).toEqual([]))
})

it('a listing asked for before something left keeps it out, and one asked for afterwards decides again', async () => {
  const drive = new FakeDrive('owner')
  const { workspace } = await connect(drive)
  const { breakdowns: root } = workspace
  const course = drive.seedFolder(root.id, 'Course', true)
  const [trashed, moved] = await Promise.all(['trashed', 'moved'].map(id => share(drive, id, { ownedByMe: true })))
  const settle = workspace.asking()
  const clock = vi.spyOn(Date, 'now')
  workspace.removed('trashed')
  workspace.moved(moved, course, [root])
  expect(settle(course, [trashed, moved])).toEqual([])
  // It left Course only, so the folder it went to keeps it.
  expect(settle(root, [trashed, moved])).toEqual([moved])
  // Drive's listings lag behind, so one asked for right afterwards can still be old.
  expect(workspace.asking()(course, [trashed, moved])).toEqual([])
  clock.mockReturnValue(Date.now() + 10_000)
  expect(workspace.asking()(course, [trashed, moved])).toEqual([trashed, moved])
  // Each folder it left keeps it out until it comes back there.
  const other = drive.seedFolder(root.id, 'Other', true)
  workspace.moved(moved, root, [root, other])
  expect([course, root, other].map(folder => settle(folder, [moved]).length)).toEqual([0, 0, 1])
  workspace.moved(moved, other, [root, course])
  expect([course, root, other].map(folder => settle(folder, [moved]).length)).toEqual([1, 0, 0])
  workspace.moved(moved, course, [root])
  // Discovery can answer after a tile from the remembered view was deleted.
  workspace.discovered({ ...workspace, files: [trashed, moved] })
  expect(workspace.files).toEqual([moved])
  // Drive's list can also be late with something that is back from the trash.
  const between = workspace.asking()
  workspace.restored({ ...trashed, parents: [course.id] })
  expect(between(course, []).map(file => file.id)).toEqual(['trashed'])
  expect(settle(course, [trashed]).map(file => file.id)).toEqual(['trashed'])
  // What was in a restored folder is back with it.
  const inside = { ...moved, id: 'inside', parents: [course.id] }
  workspace.removed(course.id, [inside])
  expect(workspace.asking()(course, [inside]).map(file => file.id)).not.toContain('inside')
  workspace.restored(course)
  expect(workspace.asking()(course, []).map(file => file.id)).toContain('inside')
  clock.mockRestore()
})

it('keeps a shared Breakdown through every failure except lost access', async () => {
  const drive = new FakeDrive('reader')
  await share(drive, 'kept')
  const { workspace, ids, refresh } = await connect(drive)
  await refresh()
  for (const error of [new DriveError('Rate limited'), new AccessLost('Denied')]) {
    drive.getErrors.set('kept', error)
    await refresh()
    expect(ids()).toEqual(['kept'])
  }
  drive.getErrors.clear()
  drive.sharedListError = new DriveError('Try again')
  await expect(refresh()).rejects.toThrow()
  drive.sharedListError = undefined
  drive.sharedListIncomplete = true
  await expect(refresh()).rejects.toThrow()
  expect(ids()).toEqual(['kept'])
  drive.sharedListIncomplete = false

  // Drive's list can leave out a file that was only just approved.
  drive.unlisted.add('kept')
  await refresh()
  expect(ids()).toEqual(['kept'])
  drive.files = drive.files.filter(file => file.id !== 'kept')
  await refresh()
  expect(ids()).toEqual([])
  expect(workspace.known.has('kept')).toBe(false)
  expect(workspace.documents.preview('kept')).toBeUndefined()
})
