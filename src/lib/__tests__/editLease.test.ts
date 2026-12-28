import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { leaseName, LeaseRefused, requestLease, type EditLease, type Refusal } from '../drive/editLease'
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

it('a tab that refuses keeps editing, however long the other waits', async () => {
  const a = ask('a', { asked: async () => 'unsaved' })
  await pass()
  const b = ask('b')
  await pass(60_000)
  expect(b.error).toBeInstanceOf(LeaseRefused)
  expect(a.lease!.signal.aborted).toBe(false)
  // Nobody is left in the queue.
  a.lease!.release()
  await pass()
  expect(tabs.held.size).toBe(0)

  // Nor is a new owner overruled because the one before it was silent.
  ask('c')
  await pass()
  tabs.freeze('c')
  const d = ask('d', { asked: async () => 'busy' })
  await pass(700)
  const e = ask('e')
  await pass(20_000)
  expect(d.lease!.signal.aborted).toBe(false)
  expect(e.error).toBeInstanceOf(LeaseRefused)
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
