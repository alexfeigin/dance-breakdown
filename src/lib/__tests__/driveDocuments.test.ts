import { expect, it, vi } from 'vitest'
import { discoverWorkspace } from '../drive/drive'
import { openDocument, readDocument } from '../drive/driveDocuments'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { exportBreakdown } from '../breakdown/transfer'
import { FakeDrive } from './fakeDrive'
import { saveWork } from '../drive/driveSave'
import { keepWork } from '../drive/workStore'
import { resumeSave, save } from './work'

const file = new File(['recording'], 'practice.mp4', { type: 'video/mp4' })
function sample() {
  return makeBreakdown({
    title: 'Practice', description: 'Review', song: 'Song', bpm: 88,
    video: { kind: 'local', fileName: file.name },
    patterns: [
      makeSegment({ title: 'Free form', timestamp: 0, notes: 'Step', leaders: 'Lead', followers: 'Follow' }),
      makeSegment({ title: 'Sugar push', timestamp: 3.5 }), makeSegment({ title: 'Untimed' }),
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
  first.videos.shared = true
  await expect(save(first, breakdown, file, first.signal)).rejects.toThrow('private')
  // Only the user has the recording, if this browser couldn't keep it.
  await keepWork(await saveWork(first, breakdown, { path: [], found: [first.breakdowns], missing: [] }, file))
  await expect(resumeSave(first, breakdown)).rejects.toThrow('Re-open')
  expect(first.drive.contents.size).toBe(0)
  first.videos.shared = false
  await save(first, breakdown, file, first.signal)
  const { file: doc } = await save(other, breakdown, file, other.signal)
  const opened = await openDocument(other.drive, doc, other.signal)
  expect(opened.breakdown.video).toMatchObject({ id: expect.stringContaining(other.account.permissionId) })
})

it('opens every kind of Video reference and refuses damaged documents', () => {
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
