import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FakeDrive } from './fakeDrive'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { documentContent } from '../drive/driveDocuments'

vi.mock('../kv', () => import('./fakeKv'))
const kv = await import('./fakeKv')
const { commit } = kv
let page: ReturnType<typeof kv.fakePage>
beforeEach(() => {
  // An earlier test's autosave must not write into this one.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  kv.resetKv()
  vi.stubGlobal('BroadcastChannel', undefined)
  kv.fakeStorage()
  page = kv.fakePage()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function setup() {
  vi.resetModules()
  vi.doMock('../kv', () => kv)
  const store = await import('../../composables/store')
  const { state } = await import('../../composables/localState')
  const { createBreakdown } = await import('../../composables/localBreakdowns')
  const { saveLocally } = await import('../../composables/localCopy')
  const { readCopySource } = await import('../drive/driveCopy')
  await store.loadStore()
  const drive = new FakeDrive('student')
  const controller = new AbortController()
  const { signal } = controller
  const breakdowns = drive.seedFolder('workspace', 'Breakdowns', true)
  const target = { drive, account: await drive.account(), signal, breakdowns }
  const breakdown = makeBreakdown({
    title: 'Feedback', video: { kind: 'drive', id: 'clip' },
    patterns: [makeSegment({ title: 'Turn', timestamp: 1.5 })],
  })
  await drive.upload({ id: 'clip', create: { parent: 'teacher', name: 'Class.mp4' }, data: new Blob(['recording'], { type: 'video/mp4' }) }, signal)
  await drive.upload({ id: 'doc', create: { parent: 'teacher', name: 'Feedback.breakdown' },
    data: new Blob([JSON.stringify(documentContent(breakdown))], { type: 'application/json' }) }, signal)
  // The teacher's, in a folder this account can't see.
  drive.files.find(file => file.id === 'doc')!.ownedByMe = false
  const read = () => readCopySource(drive, { id: 'doc' }, signal)
  return { state, createBreakdown, saveLocally, drive, controller, signal, target, read }
}

async function reload() {
  kv.crash()
  vi.resetModules()
  vi.doMock('../kv', () => kv)
  const store = await import('../../composables/store')
  const { state } = await import('../../composables/localState')
  await store.loadStore()
  return state.breakdowns.map(item => item.title).sort()
}

it('a local copy that fails or is cancelled leaves nothing behind', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const { saveLocally, createBreakdown, state, target, read, signal, drive } = await setup()
  createBreakdown({ title: 'Unsaved work' })
  const source = await read()
  const titles = () => state.breakdowns.map(item => item.title)
  vi.spyOn(drive, 'media').mockRejectedValueOnce(new Error('Connection lost'))
  await expect(saveLocally(target, source, 'download', signal, vi.fn())).rejects.toThrow('Connection lost')
  expect(titles()).toEqual(['Unsaved work'])

  // The recording is replaced between the choice and the download.
  const metadata = drive.metadata.bind(drive)
  let reads = 0
  vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
    if (ref.id === 'clip' && ++reads === 2) await drive.upload({ id: 'clip', data: new Blob(['different recording'], { type: 'video/mp4' }) }, signal)
    return metadata(ref)
  })
  await expect(saveLocally(target, source, 'download', signal, vi.fn())).rejects.toThrow('changed in Drive')
  expect(titles()).toEqual(['Unsaved work'])

  // The browser is full, and the page is hidden while it tries.
  let fail!: (error: Error) => void
  commit.mockClear()
  commit.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject })).mockRejectedValue(new Error('Full'))
  const saving = expect(saveLocally(target, source, 'none', signal, vi.fn())).rejects.toThrow('could not store')
  await vi.waitFor(() => expect(commit).toHaveBeenCalled())
  page.hide()
  fail(new Error('Full'))
  await saving
  expect(await reload()).toEqual(['Unsaved work'])

  // Disconnected during the download.
  const second = await setup()
  vi.spyOn(second.drive, 'media').mockImplementationOnce(async () => {
    second.controller.abort()
    return new Blob(['recording']).stream()
  })
  await expect(second.saveLocally(second.target, await second.read(), 'download', new AbortController().signal, vi.fn())).rejects.toThrow()
  expect(second.state.breakdowns.some(item => item.title === 'Feedback')).toBe(false)
})
