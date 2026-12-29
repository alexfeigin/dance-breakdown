import { computed, shallowReactive } from 'vue'
import { forgetEarlier, isPassing } from '../lib/drive/driveErrors'
import { newId } from '../lib/ids'
import { retryDelay } from '../lib/retry'
import { drivePrefix } from '../lib/storageKeys'
import { causedBy } from '../lib/userFacingError'
import type { MoveWork, Work } from '../lib/drive/workState'
import {
  beginWork, dropFile, endWork, fileOf, isUnstored, keepFile, keepWork, loadWork, postponeWork, RecordUnavailable, resumeWork, stopWork, storeEnd, Superseded, workKey,
} from '../lib/drive/workStore'
import type { Workspace } from './driveWorkspace'
import { during, tell } from './messages'
import { untilAny } from '../lib/signals'

/*
 * Work with Drive that takes long or several steps. It belongs to the app, not to the page that started it. What
 * is still to do is stored before it begins, so that `unfinishedWork.ts` can go on with it later. A Web Lock makes
 * sure that one tab does it. The records and their states are in `workState.ts`. This decides which event follows from
 * how a try ends:
 *
 *   it worked                             finish
 *   Cancel                                stop, stored at once
 *   the connection ended                  none, and any tab goes on once the account is back
 *   Drive didn't answer                   wait, and any tab goes on after a pause
 *   this browser's storage didn't answer  none, and this tab looks again after a pause
 *   the tab closed                        none, and the next tab that gets the lock goes on
 *   anything else                         stop, and the user is told why
 */

/** What this tab is doing now. */
const running = shallowReactive(new Map<string, Work>())
export const isRunning = (work: Pick<Work, 'account' | 'kind' | 'of'>) => running.has(workKey(work))
/** Changes whenever something begins or ends here. */
export const runningNow = computed(() => [...running.keys()].join())
/** The ID of the Local Breakdown that is being saved to Drive. */
export const savingNow = computed(() => [...running.values()].find(work => work.kind === 'save')?.of)

/** For everything about one item, also if several records are. */
export const lockFor = ({ account, kind, of }: Work) => drivePrefix + workKey({ account, kind, of })
/** Without Web Locks, nothing tells whether another tab is doing it, so the app doesn't go on by itself. */
export const canContinue = () => typeof navigator !== 'undefined' && !!navigator.locks

/**
 * How it ended.
 * - `busy`: it didn't start, because it is being done already, here or in another tab.
 * - `gone`: there was nothing left to go on with. Another tab finished or stopped it, or a reset removed it.
 * - `waiting`: Drive or this browser's storage didn't answer, or the connection has expired. The app goes on with it by itself, and says so meanwhile.
 * - `stopped`: by the user, with **Cancel**.
 * - `failed`: only the user can do something about it.
 */
export type Ending<T> = { state: 'done'; value: T } | { state: 'busy' } | { state: 'gone' } | { state: 'waiting' } | { state: 'stopped' } | { state: 'failed'; cause: unknown }

interface Task<T, W extends Work> {
  /** What it says until there is progress. */
  text: (work: W) => string
  /** On the button that stops it. */
  cancel: string
  /** Kept in this browser until it is in Drive. Work that is `continued` gets the one that was kept. */
  file?: File
  /** The app goes on with it by itself, so `work` counts only as far as it is still stored. */
  continued?: boolean
  /** Does what the button does. */
  stop?: AbortController
  /** The page's own reason to stop, such as another tab that took over editing. */
  until?: AbortSignal
  /** `keep` stores `work` after a change to it. Done means that nothing at all is left to do. */
  run: (work: W, tools: { keep: () => Promise<void>; signal: AbortSignal; report: (text: string) => void; file?: File }) => Promise<T>
}

/** Do it, in this tab only. `work` gets the claims of an earlier try, if there was one. */
export async function carryOut<T, W extends Work>(target: Workspace, work: W, task: Task<T, W>): Promise<Ending<T>> {
  const key = workKey(work)
  const taken = { state: task.continued ? 'gone' : 'busy' } as const
  if (running.has(key)) return taken
  running.set(key, work)
  try {
    if (!canContinue()) return await perform(target, work, task)
    // The user asks again for what this tab still holds. It holds on, in case that can't be stored either.
    const again = holding.get(key)
    if (again && !task.continued) return await new Promise((resolve, reject) => { again(() => perform(target, work, task).then(resolve, reject)) })
    return await new Promise((resolve, reject) => {
      navigator.locks.request(lockFor(work), { ifAvailable: true }, async lock => {
        if (!lock) return resolve(taken)
        const ending = await perform(target, work, task)
        const held = holdUntilStored(work)
        resolve(ending)
        await held
      }).catch(reject)
    })
  } finally {
    running.delete(key)
  }
}

/** By record: does something under the lock that this tab holds for work that ended. */
const holding = new Map<string, (work: () => Promise<unknown>) => void>()
/**
 * Nothing in this browser could store that the work ended. Another tab doesn't know that, and must not go on with it.
 * So this one keeps the lock until that is stored, or a new try of the user, which replaces it.
 */
async function holdUntilStored(work: Work) {
  const key = workKey(work)
  if (!isUnstored(work)) return
  let next: (() => Promise<unknown>) | undefined
  let wake = () => {}
  holding.set(key, task => { next = task; wake() })
  // What is asked for just as the end was stored is still done here.
  for (let tries = 1; next || isUnstored(work); tries++) {
    if (!next) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await new Promise<void>(resolve => { wake = resolve; timer = setTimeout(resolve, retryDelay(tries)) })
      clearTimeout(timer)
    }
    const task = next
    next = undefined
    if (task) await task()
    else await storeEnd(work)
  }
  holding.delete(key)
}

async function perform<T, W extends Work>(target: Workspace, work: W, { text, cancel, file, continued, stop = new AbortController(), until, run }: Task<T, W>): Promise<Ending<T>> {
  const key = workKey(work)
  // What isn't known or stored changes nothing: an earlier try stays as it is, and so does work that waits.
  try {
    if (continued) {
      if (!await resumeWork(work)) return { state: 'gone' }
      file = await fileOf(work)
    } else {
      work.kept = file && newId()
      const before = await beginWork(work)
      announce()
      // Only now, because until then the earlier try could still go on.
      if (before) await dropFile(before)
    }
    stalled.delete(key)
  } catch (cause) {
    if (!continued) return { state: 'failed', cause }
    stall(key, storageFailed)
    return { state: 'waiting' }
  }
  const signal = untilAny(target.signal, stop.signal, until)
  /** Stored at once, because what is under way can take long to end, and the tab can close before that. */
  let stopping: Promise<boolean> | undefined
  const stopped = () => { stopping = stopWork(work) }
  if (stop.signal.aborted) stopped()
  else stop.signal.addEventListener('abort', stopped, { once: true })
  // Not waited for: sending it matters more, and it only helps if this tab closes.
  const kept = continued || !file ? undefined : keepFile(work, file)
  try {
    const value = await during(text(work), report => run(work, { keep: () => keepWork(work), signal, report, file }),
      { actions: [{ label: cancel, run: () => stop.abort() }], signal: target.accountSignal })
    await Promise.all([kept, stopping])
    await endWork(work)
    return { state: 'done', value }
  } catch (cause) {
    await kept
    if (!stopping && !until?.aborted) {
      if (causedBy(cause, Superseded)) return { state: 'gone' }
      if (target.signal.aborted) return { state: 'waiting' }
      if (causedBy(cause, RecordUnavailable)) {
        // Nothing was sent without its record, so this can go on from what is stored.
        stall(key, storageFailed)
        return { state: 'waiting' }
      }
      if (isPassing(cause)) {
        // If that can't be stored, the record is as it was, and only this tab pauses.
        await postponeWork(work, retryAt).catch(() => stall(key, storageFailed))
        return { state: 'waiting' }
      }
    }
    const stored = await (stopping ?? stopWork(work))
    // Not after Cancel: the user hasn't heard of it, so the next try tells.
    if (stored && !stopping) await forgetEarlier(cause)
    if (!stored) {
      tell('This browser could not store that this was stopped. It stays stopped while this tab is open, and the app keeps trying to store it: ' + text(work),
        { tone: 'warning', signal: target.accountSignal })
    }
    return stopping ? { state: 'stopped' } : { state: 'failed', cause }
  } finally {
    stop.signal.removeEventListener('abort', stopped)
  }
}

/** How long to wait after Drive didn't answer, if the browser doesn't say that it is online again. */
const retryAfter = [30_000, 60_000, 5 * 60_000]
const retryAt = (tries: number) => Date.now() + retryAfter[Math.min(tries, retryAfter.length - 1)]

/** Before looking again, if no record says when that makes sense. */
export const pause = 30_000
/** Work that this tab couldn't go on with although Drive may answer, by record, and why. Only here, because storage can be the reason. */
export const stalled = shallowReactive(new Map<string, { until: number; why: string }>())
export const stall = (key: string, why: string) => { stalled.set(key, { until: Date.now() + pause, why }) }
export const storageFailed = 'This browser’s storage doesn’t answer right now.'

const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(drivePrefix + 'work')
/** Other tabs line up for it, in case this one closes. */
const announce = () => channel?.postMessage('begun')
export function whenAnnounced(look: () => void) {
  channel?.addEventListener('message', look)
  return () => channel?.removeEventListener('message', look)
}

/**
 * For a short step that must not be cut off unnoticed, and can't be repeated. It gets a record when it begins, which is
 * gone once the user could be told how it ended. What is left after that was cut off: see `tellIfCutOff`.
 */
export async function watchOver<T extends { problem?: string } | undefined>(
  target: Pick<Workspace, 'accountSignal'>, work: MoveWork, step: (begin: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const run = async () => {
    let begun = false
    let clean = false
    try {
      const result = await step(async () => {
        begun = true
        // The step itself is safe, so it doesn't depend on this.
        await beginWork(work).catch(() => {})
      })
      clean = !result?.problem
      return result
    } finally {
      // Nobody hears of a problem once the account is gone. The next time it is here, somebody does.
      if (begun && (clean || !target.accountSignal.aborted)) await endWork(work)
    }
  }
  return canContinue() ? navigator.locks.request(lockFor(work), run) as Promise<T> : run()
}
/** Once for each step that was cut off, in one tab: the lock is held from the look at the record until it is gone. */
export const tellIfCutOff = (target: Workspace, work: MoveWork, say: (work: MoveWork) => void) =>
  navigator.locks.request(lockFor(work), { signal: target.signal }, async () => {
    const left = await loadWork(work)
    if (!left?.going || target.signal.aborted) return
    say(left)
    await endWork(left)
  })
