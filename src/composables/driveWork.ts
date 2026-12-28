import { computed, shallowReactive } from 'vue'
import { isPassing } from '../lib/drive/driveErrors'
import { newId } from '../lib/ids'
import { drivePrefix } from '../lib/storageKeys'
import { dropFile, endWork, fileOf, keepFile, keepWork, loadWork, stopWork, workKey, type Work } from '../lib/drive/workStore'
import type { Workspace } from './driveWorkspace'
import { during, tell } from './messages'
import { untilAny } from '../lib/signals'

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
    // The user can have begun again while this waited for the lock. Nothing of what was read before that may be left.
    for (const key in work) delete work[key]
    Object.assign(work, stored)
    file = await fileOf(work)
  }
  const signal = untilAny(target.signal, stop.signal, until)
  const keep = () => keepWork(work)
  let kept: Promise<void> | undefined
  try {
    work.going = true
    const before = continued ? undefined : await loadWork(work)
    if (!continued) work.kept = file && newId()
    // It may only go on where this is stored, so without that it doesn't begin.
    await keep()
    announce()
    // Only now, because until then the earlier try could still go on.
    if (before) await dropFile(before)
    // Not waited for: sending it matters more, and it only helps if this tab closes.
    kept = file && keepFile(work, file)
    const value = await during(text(work), report => run(work, { keep, signal, report, file }),
      { actions: [{ label: cancel, run: () => stop.abort() }], signal: target.accountSignal })
    await kept
    await endWork(work)
    return { state: 'done', value }
  } catch (cause) {
    await kept
    const stopped = stop.signal.aborted
    if (!stopped && !until?.aborted && (target.signal.aborted || isPassing(cause))) {
      if (!target.signal.aborted) await postpone(work)
      return { state: 'waiting' }
    }
    if (!await stopWork(work)) {
      tell('This browser could not store that this was stopped, so it may start again after a reload. Cancel it again then: ' + text(work),
        { tone: 'warning', signal: target.accountSignal })
    }
    return stopped ? { state: 'stopped' } : { state: 'failed', cause }
  }
}

/** How long to wait after Drive didn't answer, if the browser doesn't say that it is online again. */
const retryAfter = [30_000, 60_000, 5 * 60_000]
/** For every tab, so that they don't take turns without a pause. */
async function postpone(work: Work) {
  const tries = work.later?.tries ?? 0
  work.later = { tries: tries + 1, at: Date.now() + retryAfter[Math.min(tries, retryAfter.length - 1)] }
  // If that can't be stored, the record is as it was, and only the pause is lost.
  await keepWork(work).catch(() => {})
}

const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(drivePrefix + 'work')
/** Other tabs line up for it, in case this one closes. */
const announce = () => channel?.postMessage('begun')
export function whenAnnounced(look: () => void) {
  channel?.addEventListener('message', look)
  return () => channel?.removeEventListener('message', look)
}

/** For a short step that must not be cut off unnoticed. The record is gone once it is over, however it ended. */
export async function watchOver<T>(work: Work, step: (begin: () => Promise<void>) => Promise<T>): Promise<T> {
  const run = async () => {
    try {
      // The step itself is safe, so it doesn't depend on this.
      return await step(() => keepWork(work).catch(() => {}))
    } finally {
      await endWork(work)
    }
  }
  return canContinue() ? navigator.locks.request(lockFor(work), run) as Promise<T> : run()
}
