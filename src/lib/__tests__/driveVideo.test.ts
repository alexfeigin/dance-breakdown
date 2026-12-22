import { expect, it, vi } from 'vitest'
import { downloadVideo, recordingChanged } from '../driveVideo'
import { FakeDrive } from './fakeDrive'

async function setup() {
  const drive = new FakeDrive('owner')
  const grant = new AbortController()
  const target = { drive, account: await drive.account(), signal: grant.signal }
  const ref = { id: 'movie' }
  const file = await drive.upload({ ...ref, create: { name: 'First', parent: 'videos' }, data: new Blob(['clip']) }, grant.signal)
  const media = vi.spyOn(drive, 'media')
  function read(signal = grant.signal) {
    return downloadVideo(target, ref, signal, vi.fn())
  }
  return { target, grant, read, media, file, drive, ref }
}

it('shares one transfer across consumers but checks each permission and revision', async () => {
  const { read, file, drive, ref, grant, media, target } = await setup()
  const playing = new AbortController()
  const [first, second] = await Promise.all([read(playing.signal), read()])
  expect(first.data).toBe(second.data)
  playing.abort()
  file.name = 'Moved'
  expect((await read()).name).toBe('Moved')
  file.capabilities!.canDownload = false
  await expect(read()).rejects.toThrow('denied')
  file.capabilities!.canDownload = true
  drive.getErrors.set(file.id, new Error('expired'))
  await expect(read()).rejects.toThrow('expired')
  drive.getErrors.clear()
  expect(media).toHaveBeenCalledTimes(1)
  await downloadVideo({ ...target, account: { permissionId: 'another' } }, ref, grant.signal, vi.fn())
  expect(media).toHaveBeenCalledTimes(2)
  await drive.upload({ ...ref, data: new Blob(['next']) }, grant.signal)
  expect(await (await read()).data.text()).toBe('next')
  expect(media).toHaveBeenCalledTimes(3)
  file.sha256Checksum = undefined
  await read()
  await read()
  expect(media).toHaveBeenCalledTimes(5)
  grant.abort()
  await expect(read(new AbortController().signal)).rejects.toThrow()
  expect(media).toHaveBeenCalledTimes(5)
})

it('keeps cached and uncached transfers apart but joins each kind', async () => {
  const { target, ref, grant, media } = await setup()
  const read = (persist: boolean) => downloadVideo(target, ref, grant.signal, vi.fn(), persist)
  const uncached = await read(false)
  const cached = await read(true)
  expect(media).toHaveBeenCalledTimes(2)
  expect((await read(false)).data).toBe(uncached.data)
  expect((await read(true)).data).toBe(cached.data)
  expect(media).toHaveBeenCalledTimes(2)
})

it('rejects truncated and same-length wrong content and retries without stale bytes', async () => {
  const { read, drive, ref, media } = await setup()
  for (const text of ['cl', 'fake']) {
    drive.contents.set(ref.id, new Blob([text]))
    await expect(read()).rejects.toThrow('incomplete or changed')
  }
  drive.contents.set(ref.id, new Blob(['clip']))
  expect(await (await read()).data.text()).toBe('clip')
  expect(media).toHaveBeenCalledTimes(3)
})

it('ends an interrupted stream on grant loss and rejects late results', async () => {
  const { read, grant, media } = await setup()
  const cancel = vi.fn()
  media.mockResolvedValueOnce(new ReadableStream({ cancel }))
  const result = read(new AbortController().signal)
  await vi.waitFor(() => expect(media).toHaveBeenCalled())
  grant.abort()
  await expect(result).rejects.toThrow()
  expect(cancel).toHaveBeenCalledOnce()
})

it('prefers comparable checksums to revision changes when returning to playback', async () => {
  const { read, file } = await setup()
  file.headRevisionId = 'first'
  const { identity } = await read()
  expect(recordingChanged(identity, { ...file, headRevisionId: 'second' })).toBe(false)
  expect(recordingChanged(identity, { ...file, sha256Checksum: 'changed' })).toBe(true)
  expect(recordingChanged(identity, { ...file, sha256Checksum: undefined, size: undefined })).toBe(false)
  expect(recordingChanged(identity, { ...file, sha256Checksum: undefined, headRevisionId: 'second' })).toBe(true)
})

it('accepts exactly 250 MB and refuses larger metadata even on uncached retry', async () => {
  const { file, media, read, target, ref, grant } = await setup()
  file.size = '250000001'
  await expect(read()).rejects.toThrow('250 MB')
  await expect(downloadVideo(target, ref, grant.signal, vi.fn(), false)).rejects.toThrow('250 MB')
  expect(media).not.toHaveBeenCalled()
  file.size = '250000000'
  media.mockRejectedValueOnce(new Error('transfer started'))
  await expect(read()).rejects.toThrow('transfer started')
})

it('stops an uncached stream at the limit when Drive omits the size', async () => {
  const { file, read, media } = await setup()
  file.size = undefined
  // Simulate a large response without allocating the recording in the test.
  const chunk = new Uint8Array(1)
  Object.defineProperty(chunk, 'length', { value: 250_000_000 })
  const cancel = vi.fn()
  media.mockResolvedValueOnce(new ReadableStream({
    start(controller) {
      controller.enqueue(chunk)
      controller.enqueue(new Uint8Array(1))
    },
    cancel,
  }))
  await expect(read()).rejects.toThrow('250 MB')
  expect(cancel).toHaveBeenCalledOnce()
})
