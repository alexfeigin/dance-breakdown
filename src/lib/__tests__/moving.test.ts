import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { confirmation } from '../../composables/confirmation'
import { createDriveSession } from '../../composables/driveSession'
import { moveInDrive } from '../../composables/moving'
import { messages, missed, tell, undoLast } from '../../composables/messages'
import type { DriveFile } from '../drive/drive'
import { folderHover, openDelay } from '../folderHover'
import { documentContent } from '../drive/driveDocuments'
import { makeBreakdown } from '../breakdown/seed'
import { FakeDrive } from './fakeDrive'
import { unfinishedWork } from '../drive/workStore'

vi.mock('idb-keyval', () => import('./fakeViews'))
// Files of this browser play in a page, which there is none of here.
vi.mock('../../composables/localVideos', () => ({}))
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A connected library with a Breakdown beside two folders. */
async function setup() {
  const storage = new Map<string, string>()
  vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => [from, to] })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key),
  })
  const drive = new FakeDrive('owner')
  const session = createDriveSession(async () => ({ access_token: 'owner', expires_in: 3600 }), () => drive)
  await session.connect()
  const workspace = session.workspace.value!
  const { breakdowns } = workspace
  const [course, other] = ['Course', 'Other'].map(name => drive.seedFolder(breakdowns.id, name, true))
  const item = await drive.upload({
    id: 'turn', create: { parent: breakdowns.id, name: 'Turn.breakdown' },
    data: new Blob([JSON.stringify(documentContent(makeBreakdown({ title: 'Turn' })))], { type: 'application/json' }),
  }, new AbortController().signal)
  workspace.browsed([breakdowns], [item, course, other])
  workspace.listed([breakdowns, course], [])
  return { drive, session, workspace, breakdowns, course, other, item }
}

it('a dropped item goes where it was dropped, even if a listing arrives late', async () => {
  const { session, workspace, breakdowns, course, other, item } = await setup()
  // Both folders were asked for before the drop, and Course is still loading then.
  const late = workspace.asking()
  let loaded!: () => void
  const hover = folderHover<DriveFile[]>(() => new Promise<void>(resolve => { loaded = resolve }))
  hover.move({ x: 0, y: 0 }, { key: course.id, path: [breakdowns, course] })
  await vi.advanceTimersByTimeAsync(openDelay)
  const { into, settled } = hover.drop()
  expect(settled).toBe(false)
  loaded()
  // From there on it counts where the pointer goes: over another folder, or over none.
  const elsewhere = async (place?: { key: string; path: DriveFile[] }) => {
    hover.move({ x: 0, y: 0 }, { key: course.id, path: [breakdowns, course] })
    await vi.advanceTimersByTimeAsync(openDelay)
    hover.move({ x: 50, y: 0 }, place)
    return hover.drop()
  }
  expect(await elsewhere({ key: other.id, path: [breakdowns, other] })).toEqual({ into: [breakdowns, other], settled: true })
  expect(await elsewhere()).toEqual({ into: [breakdowns, course], settled: true })
  await moveInDrive(workspace, item, [breakdowns], into!)
  expect(item.parents).toEqual([course.id])
  const names = (files: DriveFile[]) => files.map(file => file.name)
  expect(names(workspace.remembered([breakdowns])!)).toEqual(['Course', 'Other'])
  expect(names(workspace.remembered([breakdowns, course])!)).toEqual(['Turn.breakdown'])
  expect(names(late(breakdowns, [item, course, other]))).toEqual(['Course', 'Other'])
  expect(names(late(course, []))).toEqual(['Turn.breakdown'])
  await session.disconnect()
})

it('says whose access Undo could not take back, and to nobody after Disconnect', async () => {
  const { drive, session, workspace, breakdowns, course, item } = await setup()
  const guest = { id: 'guest', type: 'user', role: 'reader', emailAddress: 'guest@example.test' }
  course.shared = true
  item.parents = [course.id]
  drive.grants.set(course.id, [guest])
  drive.grants.set(item.id, [guest])
  // What people have through a folder ends when the item leaves it.
  const update = drive.update.bind(drive)
  vi.spyOn(drive, 'update').mockImplementationOnce(async (...args) => {
    drive.grants.delete(item.id)
    return update(...args)
  })
  const move = async (from: DriveFile[], to: DriveFile[]) => {
    const moved = moveInDrive(workspace, item, from, to)
    await vi.waitFor(() => confirmation.value!.finish({ alternative: false }))
    return moved
  }
  expect((await move([breakdowns, course], [breakdowns]))!.added).toHaveLength(1)
  drive.deniedShares.add(item.id)
  expect(undoLast()).toBe(true)
  await vi.waitFor(() => expect(messages.at(-1)?.text).toContain('guest@example.test'))
  expect(item.parents).toEqual([course.id])

  // The message names a file of this account.
  await move([breakdowns, course], [breakdowns])
  expect(messages.at(-1)?.text).toContain('Turn')
  // After an expiry it is still the same account, but Undo needs the connection.
  tell('“Turn” was not shared', { tone: 'error', signal: workspace.accountSignal })
  await vi.advanceTimersByTimeAsync(3_600_000)
  await session.connect()
  expect(messages).toEqual([])
  expect(missed.map(message => message.text)).toContain('“Turn” was not shared')
  // Disconnect ends another move before Drive says who has access. That is told when this account is back.
  const again = session.workspace.value!
  item.parents = [course.id]
  drive.grants.set(item.id, [guest])
  const asked = new Promise<void>(resolve => {
    vi.spyOn(drive, 'permissions').mockImplementation(async file => {
      if (item.parents![0] === course.id) return FakeDrive.prototype.permissions.call(drive, file)
      resolve()
      return new Promise((_, reject) => again.signal.addEventListener('abort', () => reject(again.signal.reason)))
    })
  })
  const cutOff = moveInDrive(again, item, [breakdowns, course], [breakdowns]).catch(() => {})
  await vi.waitFor(() => confirmation.value!.finish({ alternative: false }))
  await asked
  await session.disconnect()
  await cutOff
  expect([...messages, ...missed]).toEqual([])
  const cut = await unfinishedWork(again.account.permissionId)
  expect(cut).toMatchObject([{ kind: 'move', name: 'Turn' }])
  // A later move of the same thing, which ends well, leaves that to be told.
  vi.mocked(drive.permissions).mockRestore()
  await session.connect()
  item.parents = [course.id]
  drive.grants.set(item.id, [])
  drive.grants.set(course.id, [])
  const later = moveInDrive(session.workspace.value!, item, [breakdowns, course], [breakdowns])
  await vi.waitFor(() => confirmation.value!.finish({ alternative: false }))
  expect((await later)!.problem).toBeUndefined()
  expect(await unfinishedWork(again.account.permissionId)).toEqual(cut)
})
