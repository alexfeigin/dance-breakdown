import { onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { DriveFile } from '../lib/drive/drive'
import { rememberedAccount } from '../lib/drive/rememberedGrant'
import { breakdownTitle, count } from '../lib/wording'
import { endWork, loadWork, RecordUnavailable, unfinishedWork, type Work } from '../lib/drive/workStore'
import { carryOutCopy } from './copyToDrive'
import { driveSession } from './driveSession'
import type { Workspace } from './driveWorkspace'
import { canContinue, isRunning, lockFor, runningNow, whenAnnounced } from './driveWork'
import { tell, tellWhile } from './messages'
import { carryOutSave } from './saveToDrive'
import { readFailed } from './store'
import { state } from './localState'
import { carryOutVideo } from './uploadVideo'
import { useEventListener } from '@vueuse/core'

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
    resume: (target, work) => carryOutSave(target, work, undefined, true),
    unfinished: ({ title }) => ['Saving “' + breakdownTitle(title) + '” to Google Drive', 'It is still on this browser.'],
  },
  copy: {
    resume: (target, work, open) => carryOutCopy(target, work, open),
    unfinished: () => ['Saving a copy to Google Drive', 'The original stays as it is.'],
  },
  video: {
    resume: (target, work) => carryOutVideo(target, work),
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

/** Before looking again, if nothing says when that makes sense. */
const pause = 30_000

/** For the app itself, once. */
export function useUnfinishedWork() {
  const router = useRouter()
  const open = async (file: DriveFile) => !await router.push({ name: 'drive', params: { fileId: file.id } })
  /** What waits for a connection, and isn't being done in any tab. */
  const waiting = shallowRef<Work[]>([])
  /** By lock, with the connection it is lined up for. */
  const queued = new Map<string, AbortSignal>()
  /** What could not even begin, by lock, and why. Only here, because storage may be the reason. */
  const failed = shallowReactive(new Map<string, { until: number; why: string }>())
  /** What is unfinished isn't known. */
  const unreadable = ref(false)
  let turn: Promise<unknown> = Promise.resolve()
  /** Some of it was tried again already. */
  const trying = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  /** The account this tab belongs to, or the one that the next page would connect with. */
  const account = () => driveSession.workspace.value?.account.permissionId ?? driveSession.lapsed.value?.account ?? rememberedAccount()

  async function resume(target: Workspace, found: Work, now: boolean) {
    const name = lockFor(found)
    if (queued.get(name) === target.signal || isRunning(found)) return
    if (!now && (failed.get(name)?.until ?? 0) > Date.now()) return
    queued.set(name, target.signal)
    try {
      // Another tab that is doing it keeps the lock. When that closes, this one goes on.
      await navigator.locks.request(name, { signal: target.signal }, () => {})
      const next = turn.then(async () => {
        // It may be finished, stopped or begun again by now.
        const work = await loadWork(found)
        if (!work?.going || isRunning(work) || target.signal.aborted) return
        // The tab that had it is waiting for Drive. `now` says that this can work already, unless that was found out since.
        if (work.later && work.later.at > Date.now() && !(now && work.later.tries === found.later?.tries)) return
        await kindOf(work).resume(target, work, open)
        failed.delete(name)
      }).catch(cause => {
        console.error('Going on with work failed', cause)
        failed.set(name, { until: Date.now() + pause, why: cause instanceof RecordUnavailable ? 'This browser’s storage doesn’t answer right now.' : 'It could not begin.' })
      })
      turn = next
      await next
    } catch { /* The connection ended first. The next one looks again. */ } finally {
      if (queued.get(name) === target.signal) queued.delete(name)
    }
  }

  /** `now`: don't wait until the next try is due. */
  const look = (now = false) => check(now).catch(cause => {
    // Nothing is known, so nothing is done or removed.
    console.error('Reading unfinished work failed', cause)
    unreadable.value = true
    clearTimeout(timer)
    timer = setTimeout(() => look(), pause)
  })
  async function check(now: boolean) {
    clearTimeout(timer)
    const id = account()
    // What is on this browser has to be known first.
    if (!id || !state.loaded || readFailed.value) {
      waiting.value = []
      return
    }
    const works = await unfinishedWork(id)
    unreadable.value = false
    if (id !== account()) return
    // Not every page connects by itself. An unfinished save is a reason to, on any page.
    if (works.length) driveSession.prepare()
    const target = driveSession.workspace.value
    if (target && canContinue()) await Promise.all(works.map(work => resume(target, work, now)))
    await show()
  }
  async function show() {
    const id = account()
    const works = id ? await unfinishedWork(id) : []
    const held = new Set(canContinue() ? (await navigator.locks.query()).held?.map(lock => lock.name) : [])
    if (id !== account()) return
    const unfinished = works.filter(work => kindOf(work).unfinished)
    waiting.value = unfinished.filter(work => !isRunning(work) && !held.has(lockFor(work))
      && queued.get(lockFor(work)) !== (driveSession.workspace.value?.signal ?? null))
    clearTimeout(timer)
    trying.value = unfinished.some(work => work.later)
    if (waiting.value.length && driveSession.workspace.value && canContinue()) {
      // This just looked. What is due and still waits didn't work, so it never tries again without a pause.
      const due = Math.min(...waiting.value.map(work => Math.max(work.later?.at ?? 0, failed.get(lockFor(work))?.until ?? 0) - Date.now()).map(left => left > 0 ? left : pause))
      timer = setTimeout(() => look(), due)
    }
  }

  /** Seen again, or online again: whatever waited may be possible now. */
  const back = () => { if (!document.hidden) void look(true) }
  watch([driveSession.workspace, () => driveSession.lapsed.value?.account, () => state.loaded, readFailed], () => look(true), { immediate: true })
  watch(runningNow, () => show().catch(() => look()))
  const leave = whenAnnounced(() => void look())
  useEventListener(window, 'online', back)
  useEventListener(document, 'visibilitychange', back)
  onScopeDispose(() => {
    clearTimeout(timer)
    leave()
  })

  /** Whose work the message is about. It must not outlast that account, also while nothing can be read. */
  let toldFor: string | undefined
  tellWhile(() => {
    const mine = account()
    if (!mine || driveSession.connecting.value) return ''
    if (unreadable.value) return 'This browser’s storage doesn’t answer, so the app can’t tell whether work with Google Drive is unfinished. It keeps trying.'
    const [first, ...others] = waiting.value.filter(work => work.account === mine)
    if (!first) return ''
    const [what, kept] = kindOf(first).unfinished!(first)
    const more = others.length ? ' ' + count(others.length, 'other task') + ' also ' + (others.length === 1 ? 'waits.' : 'wait.') : ''
    return what + ' isn’t finished. ' + kept + ' ' + (!canContinue() ? 'This browser can’t go on with it by itself, so start it again.'
      : driveSession.workspace.value ? (failed.get(lockFor(first))?.why ?? 'Drive doesn’t answer right now.') + ' The app keeps trying.'
        : 'It goes on when you reconnect.') + more
  }, () => (toldFor = account(), {
    tone: 'warning',
    signal: driveSession.workspace.value?.accountSignal,
    actions: driveSession.workspace.value ? [] : [{ label: 'Reconnect', run: () => driveSession.connect() }],
    // The next try isn't news. Otherwise the message would come back after each.
  }), { lasts: () => toldFor === account() && (driveSession.connecting.value || trying.value) })
  return { waits: () => waiting.value.length > 0 }
}
