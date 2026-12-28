import { computed, shallowReactive } from 'vue'
import { isPassing } from '../lib/driveErrors'
import { drivePrefix } from '../lib/storageKeys'
import { dropFile, endWork, keepFile, keepWork, loadWork, workKey, type Work } from '../lib/workStore'
import type { Workspace } from './drive'
import { during } from './messages'

/*
 * Work with Drive that takes long or several steps. It belongs to the app, not to the page that started it. What
 * is still to do is stored before it begins, so that `unfinishedWork.ts` can go on with it later. A Web Lock makes
 * sure that one tab does it.
 */

/** What this tab is doing now. */
const running = shallowReactive(new Map<string, Work>())
export const isRunning = (work: Pick<Work, 'account' | 'kind' | 'of'>) => running.has(workKey(work))
/** Changes whenever something begins or ends here. */
export const runningNow = computed(() => [...running.keys()].join())
/** The ID of the Local Breakdown that is being saved to Drive. */
export const savingNow = computed(() => [...running.values()].find(work => work.kind === 'save')?.of)

export const lockFor = (work: Work) => drivePrefix + workKey(work)
/** Without Web Locks, nothing tells whether another tab is doing it, so the app doesn't go on by itself. */
export const canContinue = () => typeof navigator !== 'undefined' && !!navigator.locks

/**
 * How it ended.
 * - `busy`: it didn't start, because it is being done already, here or in another tab.
 * - `gone`: there was nothing left to go on with. Another tab finished or stopped it.
 * - `waiting`: the connection was lost or has expired. The app goes on with it by itself, and says so meanwhile.
 * - `stopped`: by the user, with **Cancel**.
 * - `failed`: only the user can do something about it.
 */
export type Ending<T> = { state: 'done'; value: T } | { state: 'busy' } | { state: 'gone' } | { state: 'waiting' } | { state: 'stopped' } | { state: 'failed'; cause: unknown }

interface Task<T, W extends Work> {
  /** What it says until there is progress. */
  text: string
  /** On the button that stops it. */
  cancel: string
  /** Kept in this browser until it is in Drive. */
  file?: File
  /** The app goes on with it by itself, so `work` counts only as far as it is still stored. */
  continued?: boolean
  /** Does what the button does. */
  stop?: AbortController
  /** The page's own reason to stop, such as another tab that took over editing. */
  until?: AbortSignal
  /** `keep` stores `work` after a change to it. Done means that nothing at all is left to do. */
  run: (work: W, tools: { keep: () => Promise<void>; signal: AbortSignal; report: (text: string) => void }) => Promise<T>
}

/** Do it, in this tab only. `work` has the claims of an earlier try, if there was one. */
export async function carryOut<T, W extends Work>(target: Workspace, work: W, task: Task<T, W>): Promise<Ending<T>> {
  const key = workKey(work)
  const taken = { state: task.continued ? 'gone' : 'busy' } as const
  if (running.has(key)) return taken
  running.set(key, work)
  try {
    if (!canContinue()) return await perform(target, work, task)
    return await navigator.locks.request(lockFor(work), { ifAvailable: true }, lock => lock ? perform(target, work, task) : taken)
  } finally {
    running.delete(key)
  }
}

async function perform<T, W extends Work>(target: Workspace, work: W, { text, cancel, file, continued, stop = new AbortController(), until, run }: Task<T, W>): Promise<Ending<T>> {
  if (continued) {
    const stored = await loadWork(work)
    if (!stored?.going) return { state: 'gone' }
    Object.assign(work, stored)
  }
  const signal = AbortSignal.any([target.signal, stop.signal, ...until ? [until] : []])
  const keep = () => keepWork(work)
  let kept: Promise<void> | undefined
  try {
    work.going = true
    await keep()
    // Not waited for: sending it matters more, and it only helps if this tab closes.
    kept = file && keepFile(work, file)
    const value = await during(text, report => run(work, { keep, signal, report }),
      { actions: [{ label: cancel, run: () => stop.abort() }], signal: target.accountSignal })
    await kept
    await endWork(work)
    return { state: 'done', value }
  } catch (cause) {
    await kept
    const stopped = stop.signal.aborted
    if (!stopped && !until?.aborted && (target.signal.aborted || isPassing(cause))) return { state: 'waiting' }
    // What was created so far stays known, for the user's next try.
    work.going = false
    await keep()
    await dropFile(work)
    return stopped ? { state: 'stopped' } : { state: 'failed', cause }
  }
}

/** For a short step that must not be cut off unnoticed. The record is gone once it is over, however it ended. */
export async function watchOver<T>(work: Work, step: (begin: () => Promise<void>) => Promise<T>): Promise<T> {
  const run = async () => {
    try {
      return await step(() => keepWork(work))
    } finally {
      await endWork(work)
    }
  }
  return canContinue() ? navigator.locks.request(lockFor(work), run) as Promise<T> : run()
}
