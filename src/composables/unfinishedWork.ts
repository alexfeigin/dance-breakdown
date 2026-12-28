import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { DriveFile } from '../lib/drive'
import { rememberedAccount } from '../lib/rememberedGrant'
import { breakdownTitle, count } from '../lib/wording'
import { endWork, fileOf, loadWork, unfinishedWork, type Work } from '../lib/workStore'
import { carryOutCopy } from './copyToDrive'
import { driveSession, type Workspace } from './drive'
import { canContinue, isRunning, lockFor, runningNow } from './driveWork'
import { tell, tellWhile } from './messages'
import { carryOutSave } from './saveToDrive'
import { readFailed, state } from './store'
import { carryOutVideo } from './uploadVideo'

/*
 * Goes on with work that a closed tab, a lost connection or an expiry interrupted: for the same account, in one tab,
 * and as soon as that account is connected.
 */

interface Kind<W extends Work> {
  /** Goes on, and tells what came of it. */
  resume: (target: Workspace, work: W, open: (file: DriveFile) => Promise<unknown>) => Promise<unknown>
  /** What isn't finished, and what is safe meanwhile. Nothing if it doesn't wait for a connection. */
  unfinished?: (work: W) => [what: string, kept: string]
}
const kinds: { [K in Work['kind']]: Kind<Extract<Work, { kind: K }>> } = {
  save: {
    resume: async (target, work) => carryOutSave(target, work, await fileOf(work), true),
    unfinished: ({ title }) => ['Saving “' + breakdownTitle(title) + '” to Google Drive', 'It is still on this browser.'],
  },
  copy: {
    resume: (target, work, open) => carryOutCopy(target, work, open),
    unfinished: () => ['Saving a copy to Google Drive', 'The original stays as it is.'],
  },
  video: {
    resume: async (target, work) => carryOutVideo(target, work, await fileOf(work)),
    unfinished: ({ title, fileName }) => ['Uploading “' + fileName + '” for “' + breakdownTitle(title) + '”', 'The Breakdown is unchanged.'],
  },
  // Nothing is given or taken by itself: who should have access can have changed since.
  move: {
    async resume(target, work) {
      await endWork(work)
      tell('“' + work.name + '” was being moved in Google Drive when the page closed. Check in Drive where it is and who has access to it.',
        { tone: 'warning', signal: target.accountSignal })
    },
  },
}
const kindOf = <W extends Work>(work: W) => kinds[work.kind] as unknown as Kind<W>

/** How long after a lost connection the app tries again, if the browser doesn't say that it is back. */
const retryAfter = [30_000, 60_000, 5 * 60_000]

/** For the app itself, once. */
export function useUnfinishedWork() {
  const router = useRouter()
  const open = async (file: DriveFile) => !await router.push({ name: 'drive', params: { fileId: file.id } })
  /** What waits for a connection, and isn't being done in any tab. */
  const waiting = shallowRef<Work[]>([])
  const queued = new Set<string>()
  let turn: Promise<unknown> = Promise.resolve()
  /** Since the connection last worked. */
  const tries = ref(0)
  let timer: ReturnType<typeof setTimeout> | undefined

  /** The account this tab belongs to, or the one that the next page would connect with. */
  const account = () => driveSession.workspace.value?.account.permissionId ?? driveSession.lapsed.value?.account ?? rememberedAccount()

  async function resume(target: Workspace, found: Work) {
    const name = lockFor(found)
    if (queued.has(name) || isRunning(found)) return
    queued.add(name)
    try {
      // Another tab that is doing it keeps the lock. When that closes, this one goes on.
      await navigator.locks.request(name, { signal: target.signal }, () => {})
      const next = turn.then(async () => {
        // It may be finished, stopped or begun again by now.
        const work = await loadWork(found)
        if (!work?.going || isRunning(work) || target.signal.aborted) return
        await kindOf(work).resume(target, work, open)
      })
      turn = next.catch(cause => console.error('Going on with work failed', cause))
      await next
    } catch { /* The connection ended first. The next one looks again. */ } finally {
      queued.delete(name)
    }
  }

  async function look() {
    clearTimeout(timer)
    const id = account()
    // What is on this browser has to be known first.
    if (!id || !state.loaded || readFailed.value) {
      waiting.value = []
      return
    }
    const works = await unfinishedWork(id)
    if (id !== account()) return
    // Not every page connects by itself. An unfinished save is a reason to, on any page.
    if (works.length) driveSession.prepare()
    const target = driveSession.workspace.value
    if (target && canContinue()) await Promise.all(works.map(work => resume(target, work)))
    await show()
  }
  async function show() {
    const id = account()
    const works = id ? await unfinishedWork(id) : []
    const held = new Set(canContinue() ? (await navigator.locks.query()).held?.map(lock => lock.name) : [])
    if (id !== account()) return
    const unfinished = works.filter(work => kindOf(work).unfinished)
    waiting.value = unfinished.filter(work => !isRunning(work) && !held.has(lockFor(work)))
    clearTimeout(timer)
    // A try that is under way hasn't worked yet.
    if (!unfinished.length) tries.value = 0
    if (waiting.value.length && driveSession.workspace.value && canContinue()) timer = setTimeout(look, retryAfter[Math.min(tries.value++, retryAfter.length - 1)])
  }

  /** Seen again, or online again: whatever waited may be possible now. */
  const back = () => { if (!document.hidden) void look() }
  watch([driveSession.workspace, () => driveSession.lapsed.value?.account, () => state.loaded, readFailed], look, { immediate: true })
  watch(runningNow, show)
  window.addEventListener('online', back)
  document.addEventListener('visibilitychange', back)
  onScopeDispose(() => {
    clearTimeout(timer)
    window.removeEventListener('online', back)
    document.removeEventListener('visibilitychange', back)
  })

  tellWhile(() => {
    const [first, ...others] = waiting.value
    if (!first || driveSession.connecting.value) return ''
    const [what, kept] = kindOf(first).unfinished!(first)
    const more = others.length ? ' ' + count(others.length, 'other task') + ' also ' + (others.length === 1 ? 'waits.' : 'wait.') : ''
    return what + ' isn’t finished. ' + kept + ' ' + (!canContinue() ? 'This browser can’t go on with it by itself, so start it again.'
      : driveSession.workspace.value ? 'Drive doesn’t answer right now. The app keeps trying.'
        : 'It goes on when you reconnect.') + more
  }, () => ({
    tone: 'warning',
    actions: driveSession.workspace.value ? [] : [{ label: 'Reconnect', run: () => driveSession.connect() }],
    // The next try isn't news. Otherwise the message would come back after each.
  }), { lasts: () => driveSession.connecting.value || tries.value > 0 })
}
