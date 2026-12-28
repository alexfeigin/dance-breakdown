import { expect, it, vi } from 'vitest'
import { discoverWorkspace } from '../drive'
import { openDocument, readDocument, saveLocal } from '../driveDocuments'
import { makeBreakdown, makePattern } from '../seed'
import { exportBreakdown } from '../transfer'
import { FakeDrive } from './fakeDrive'

const file = new File(['recording'], 'practice.mp4', { type: 'video/mp4' })
function sample() {
  return makeBreakdown({
    title: 'Practice', description: 'Review', song: 'Song', bpm: 88,
    video: { kind: 'local', fileName: file.name },
    patterns: [
      makePattern({ title: 'Free form', timestamp: 0, notes: 'Step', leaders: 'Lead', followers: 'Follow' }),
      makePattern({ title: 'Sugar push', timestamp: 3.5 }), makePattern({ title: 'Untimed' }),
    ],
  })
}
async function connect() {
  const drive = new FakeDrive(crypto.randomUUID())
  const controller = new AbortController()
  const signal = controller.signal
  const workspace = await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal)
  return { ...workspace, drive, controller, signal }
}

it('isolates retries by account, rejects unavailable files and refuses shared destinations', async () => {
  const first = await connect()
  const other = await connect()
  const breakdown = sample()
  await expect(saveLocal(first, breakdown, undefined, first.signal, vi.fn())).rejects.toThrow('Re-open')
  first.videos.shared = true
  await expect(saveLocal(first, breakdown, file, first.signal, vi.fn())).rejects.toThrow('private')
  expect(first.drive.contents.size).toBe(0)
  first.videos.shared = false
  await saveLocal(first, breakdown, file, first.signal, vi.fn())
  const { file: doc } = await saveLocal(other, breakdown, file, other.signal, vi.fn())
  const opened = await openDocument(other.drive, doc, other.signal)
  expect(opened.breakdown.video).toMatchObject({ id: expect.stringContaining(other.account.permissionId) })

  // A file that others can see by the time of a retry is reported, not taken for the private one.
  const { drive, signal, breakdowns, ...third } = await connect()
  const upload = drive.upload.bind(drive)
  vi.spyOn(drive, 'upload').mockImplementationOnce(async (...args) => {
    await upload(...args)
    throw new Error('Connection lost')
  })
  const save = () => saveLocal({ ...third, drive, signal, breakdowns }, { ...breakdown, video: null }, undefined, signal, vi.fn())
  await expect(save()).rejects.toThrow('Connection lost')
  drive.files.find(item => item.parents?.includes(breakdowns.id))!.shared = true
  await expect(save()).rejects.toThrow('now shared')
  expect((await save()).file.shared).toBe(false)
})

it('opens every kind of video reference and refuses damaged documents', () => {
  const breakdown = sample()
  const encode = (video: unknown) => JSON.stringify(exportBreakdown({ ...breakdown, video: video as typeof breakdown.video }))
  expect(readDocument(encode(null)).video).toBeNull()
  const recording = { kind: 'drive', id: 'clip', resourceKey: 'key' }
  expect(readDocument(encode(recording)).video).toEqual(recording)
  for (const invalid of [breakdown.video, { kind: 'drive', id: '../bad' }, { kind: 'drive', id: 'ok', resourceKey: 1 },
    { kind: 'link', url: 'https://example.com' }]) expect(() => readDocument(encode(invalid))).toThrow('Damaged')
  const invalidDate = { ...breakdown, updatedAt: -1e30, video: null }
  expect(() => readDocument(JSON.stringify(exportBreakdown(invalidDate)))).toThrow('Damaged')
  breakdown.patterns[0].timestamp = -1
  expect(() => readDocument(encode(null))).toThrow('Damaged')
  expect(() => readDocument('{')).toThrow('Damaged')
})
