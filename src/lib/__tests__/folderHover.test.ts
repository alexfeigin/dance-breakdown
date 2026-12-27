import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createDriveSession } from '../../composables/drive'
import { moveInDrive } from '../../composables/moving'
import type { DriveFile } from '../drive'
import { folderHover, openDelay } from '../folderHover'
import { exportBreakdown } from '../transfer'
import { makeBreakdown } from '../seed'
import { FakeDrive } from './fakeDrive'

vi.mock('idb-keyval', () => import('./fakeViews'))
// Files of this browser play in a page, which there is none of here.
vi.mock('../../composables/localVideos', () => ({}))
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const folder = (path: string) => ({ key: path, path })

it('a resting pointer opens one folder, not a chain', async () => {
  const open = vi.fn()
  const hover = folderHover<string>(open)
  const wait = () => vi.advanceTimersByTimeAsync(openDelay)
  hover.move({ x: 10, y: 10 }, folder('Course'))
  await vi.advanceTimersByTimeAsync(openDelay - 1)
  expect(open).not.toHaveBeenCalled()
  await wait()
  expect(open.mock.calls).toEqual([['Course']])
  // Another folder is now under the pointer, which trembles.
  expect(hover.move({ x: 10, y: 10 }, folder('Week 1'))).toBeUndefined()
  expect(hover.move({ x: 13, y: 12 }, folder('Week 1'))).toBeUndefined()
  await wait()
  expect(open).toHaveBeenCalledOnce()
  // Moved on purpose, it opens the next one. Leaving in time doesn't.
  hover.move({ x: 30, y: 10 }, folder('Week 1'))
  await wait()
  expect(open).toHaveBeenLastCalledWith('Week 1')
  hover.move({ x: 60, y: 10 }, folder('Day 1'))
  hover.move({ x: 90, y: 10 })
  await wait()
  // Neither does a folder that scrolls under a pointer at rest, but it takes a drop.
  hover.move({ x: 90, y: 10 }, folder('Day 2'))
  await wait()
  expect(open).toHaveBeenCalledTimes(2)
  expect(hover.drop()).toEqual({ into: 'Day 2', settled: true })
})

it('a dropped item goes where it was dropped, even if a listing arrives late', async () => {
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
    data: new Blob([JSON.stringify(exportBreakdown(makeBreakdown({ title: 'Turn' })))], { type: 'application/json' }),
  }, new AbortController().signal)
  workspace.browsed([breakdowns], [item, course, other])
  workspace.listed([breakdowns, course], [])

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
