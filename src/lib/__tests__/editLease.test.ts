import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { leasedDrive, leaseName, LeaseRefused, requestLease, tryLease, type EditLease, type Refusal } from '../editLease'
import { FakeDrive } from './fakeDrive'
import { fakeLocks } from './fakeLocks'

let tabs: ReturnType<typeof fakeLocks>
beforeEach(() => {
  vi.useFakeTimers()
  tabs = fakeLocks()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const never = new AbortController().signal
const name = leaseName('owner', 'file')
const agree = async () => undefined
const pass = (ms = 1) => vi.advanceTimersByTimeAsync(ms)

/** Ask from another tab and watch the outcome. */
function ask(tab: string, { signal = never, asked = agree as () => Promise<Refusal | undefined>, of = name } = {}) {
  tabs.use(tab)
  const result: { lease?: EditLease; error?: unknown } = {}
  requestLease(of, asked, signal).then(lease => { result.lease = lease }, error => { result.error = error })
  return result
}

it('hands over as soon as the editing tab agrees, and never before', async () => {
  let agreeNow!: () => void
  const asked = vi.fn(() => new Promise<undefined>(resolve => { agreeNow = () => resolve(undefined) }))
  const a = ask('a', { asked })
  await pass()
  const b = ask('b')
  // It answered at once, but its save takes long. Only silence is overruled.
  await pass(60_000)
  expect(asked).toHaveBeenCalledOnce()
  expect(b.lease).toBeUndefined()
  expect(a.lease!.signal.aborted).toBe(false)
  agreeNow()
  await pass()
  expect(b.lease!.signal.aborted).toBe(false)
  expect(a.lease!.signal.aborted).toBe(true)
  expect(b.lease!.id).not.toBe(a.lease!.id)
  await expect(a.lease!.check()).rejects.toThrow()
  await b.lease!.check()
})

it.each(['busy', 'unsaved'] as const)('a tab that refuses (%s) keeps editing, however long the other waits', async reason => {
  const a = ask('a', { asked: async () => reason })
  await pass()
  const b = ask('b')
  await pass(60_000)
  expect(b.error).toBeInstanceOf(LeaseRefused)
  expect(a.lease!.signal.aborted).toBe(false)
  // Nobody is left in the queue.
  a.lease!.release()
  await pass()
  expect(tabs.held.size).toBe(0)
})

it('takes over from a silent tab, which finds out before it writes', async () => {
  const a = ask('a')
  await pass()
  tabs.freeze('a')
  const b = ask('b')
  await pass(1400)
  expect(b.lease).toBeUndefined()
  await pass(200)
  expect(b.lease!.signal.aborted).toBe(false)
  // Still frozen, so the signal can't have reached it. Asking the browser does.
  expect(a.lease!.signal.aborted).toBe(false)
  await expect(a.lease!.check()).rejects.toThrow('Editing moved')
  const drive = new FakeDrive('owner')
  const file = drive.seedFolder('root', 'Lesson', true)
  file.capabilities!.canTrash = true
  await expect(leasedDrive(drive, a.lease!).update(file, { trashed: true }, never)).rejects.toThrow('Editing moved')
  expect(file.trashed).toBeUndefined()
  tabs.wake('a')
  await pass()
  expect(a.lease!.signal.aborted).toBe(true)
  await b.lease!.check()
})

it('never overrules a new owner because the previous one was silent', async () => {
  ask('a')
  await pass()
  tabs.freeze('a')
  const b = ask('b', { asked: async () => 'busy' })
  await pass(700)
  const c = ask('c')
  await pass(20_000)
  expect(b.lease!.signal.aborted).toBe(false)
  expect(c.lease).toBeUndefined()
  expect(c.error).toBeInstanceOf(LeaseRefused)
})

it('closing the editing tab frees the lease, and a waiting tab gets it', async () => {
  ask('a', { asked: () => new Promise(() => {}) })
  await pass()
  const b = ask('b')
  await pass(5000)
  expect(b.lease).toBeUndefined()
  tabs.close('a')
  await pass()
  expect(b.lease).toBeDefined()
})

it('a cancelled request takes nothing, then or later', async () => {
  const a = ask('a')
  await pass()
  tabs.freeze('a')
  const cancel = new AbortController()
  const b = ask('b', { signal: cancel.signal })
  await pass(1000)
  cancel.abort()
  await pass(5000)
  expect(b.lease).toBeUndefined()
  expect(b.error).toBeDefined()
  a.lease!.release()
  await pass()
  expect(tabs.held.size).toBe(0)
})

it('other Breakdowns and other accounts do not wait for each other', async () => {
  const leases = [name, leaseName('owner', 'other'), leaseName('someone', 'file')].map((of, i) => ask('tab' + i, { of }))
  await pass()
  expect(leases.every(item => item.lease)).toBe(true)
  tabs.use('late')
  expect(await tryLease(name, agree)).toBeUndefined()
})
