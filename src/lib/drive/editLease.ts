import type { Drive } from './drive'
import { newId } from '../ids'
import { timings } from '../timings'
import { UserFacingError } from '../userFacingError'
import { untilAny } from '../signals'

/**
 * One tab at a time edits a Drive Breakdown. The tab holds a Web Lock, which the
 * browser frees when the tab closes. Another tab asks for it over a channel. A tab
 * that answers decides itself when to let go. One that stays silent is overruled.
 */
export interface EditLease {
  /** New for every acquisition, also when the same tab gets it back. */
  readonly id: string
  /** Aborts when the lease is released or taken over. */
  readonly signal: AbortSignal
  /** Ask the browser who holds the lock. A tab that was frozen may not have heard yet that it lost it. */
  check(): Promise<void>
  release(): void
}

/** Why the editing tab keeps the lease. */
export type Refusal = 'busy' | 'unsaved'
/** Called when another tab wants to edit. Resolves with a refusal, or nothing to hand over. */
type Asked = () => Promise<Refusal | undefined>

type Message = { type: 'ask' | 'working' | Refusal; id: string } | { type: 'owned' }

export class LeaseRefused extends UserFacingError {
  constructor(reason: Refusal) {
    super(reason === 'busy' ? 'This Breakdown is being changed, here or in another tab. Wait for that, then try again.'
      : 'Another tab has edits that could not be stored. Save or discard them there, then try again.')
  }
}

/** Without these, editing works in every tab, as before. */
export const leasesSupported = () => typeof navigator !== 'undefined' && !!navigator.locks && typeof BroadcastChannel !== 'undefined'
export const leaseName = (account: string, file: string) => 'drive-edit:' + JSON.stringify([account, file])

/*
 * A tab holds a lock of its own for as long as it is open, also while it is frozen. So another one can tell whether
 * edits were left behind, or belong to a tab that just hands them over.
 */
const tabId = newId()
const tabLock = (id: string) => 'drive-tab:' + id
let known = false
export function thisTab() {
  if (!known && leasesSupported()) {
    known = true
    // Never given back. It ends with the tab.
    navigator.locks.request(tabLock(tabId), () => new Promise(() => {})).catch(() => {})
  }
  return tabId
}
export const tabIsOpen = async (id: string) => !!await holder(tabLock(id))

async function holder(name: string) {
  return (await navigator.locks.query()).held?.find(lock => lock.name === name)?.clientId
}

function acquire(name: string, asked: Asked, options: LockOptions) {
  return new Promise<EditLease | undefined>((resolve, reject) => {
    const ended = new AbortController()
    navigator.locks.request(name, options, async lock => {
      if (!lock) return resolve(undefined)
      const client = await holder(name)
      await new Promise<void>(free => {
        if (ended.signal.aborted) return free()
        const channel = new BroadcastChannel(name)
        const say = (message: Message) => channel.postMessage(message)
        const lease: EditLease = {
          id: newId(),
          signal: ended.signal,
          async check() {
            const current = await holder(name)
            ended.signal.throwIfAborted()
            if (current !== client) throw new Error('Editing moved to another tab')
          },
          release() {
            ended.abort()
            free()
          },
        }
        ended.signal.addEventListener('abort', () => channel.close())
        let answer: Promise<Refusal | undefined> | undefined
        channel.onmessage = async ({ data }: MessageEvent<Message>) => {
          if (data.type !== 'ask') return
          say({ type: 'working', id: data.id })
          answer ??= asked().catch(() => 'busy' as const).finally(() => { answer = undefined })
          const refusal = await answer
          if (ended.signal.aborted) return
          if (refusal) say({ type: refusal, id: data.id })
          else lease.release()
        }
        // Others that wait must ask this tab, not overrule it for the last one's silence.
        say({ type: 'owned' })
        resolve(lease)
      })
    }).then(() => ended.abort(), cause => {
      ended.abort(cause)
      reject(cause)
    })
  })
}

/** Take the lease only if no tab has it. */
export const tryLease = (name: string, asked: Asked) => acquire(name, asked, { ifAvailable: true })

/** Take the lease, asking the tab that has it to hand over. Throws `LeaseRefused` if it can't. */
export async function requestLease(name: string, asked: Asked, signal: AbortSignal): Promise<EditLease> {
  signal.throwIfAborted()
  const free = await tryLease(name, asked)
  if (free) {
    if (signal.aborted) free.release()
    signal.throwIfAborted()
    return free
  }
  const channel = new BroadcastChannel(name)
  const queue = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let stop = () => {}
  try {
    return await new Promise<EditLease>((resolve, reject) => {
      let done = false
      let question = ''
      let answered = ''
      const finish = (settle: () => void) => {
        done = true
        clearTimeout(timer)
        settle()
        queue.abort()
      }
      const got = (lease?: EditLease) => {
        if (!lease) return
        // Cancelled, or granted twice.
        if (done) lease.release()
        else finish(() => resolve(lease))
      }
      const failed = (cause: unknown) => { if (!done) finish(() => reject(cause)) }
      stop = () => failed(signal.reason)
      signal.addEventListener('abort', stop)

      async function ask() {
        clearTimeout(timer)
        const id = question = newId()
        const owner = await holder(name)
        if (done || question !== id) return
        channel.postMessage({ type: 'ask', id } satisfies Message)
        timer = setTimeout(() => {
          // One tab at a time, so nobody overrules a tab that has only just taken over.
          void navigator.locks.request(name + ':overrule', async () => {
            const settled = () => done || question !== id || answered === id
            if (settled()) return
            const now = await holder(name)
            if (settled()) return
            if (now !== owner) return void ask()
            got(await acquire(name, asked, { steal: true }))
          }).catch(failed)
        }, timings.silentTab)
      }
      channel.onmessage = ({ data }: MessageEvent<Message>) => {
        if (done) return
        if (data.type === 'owned') return void ask().catch(failed)
        if (data.type === 'ask' || data.id !== question) return
        // It answered, so it is alive. However long its save takes, only it can tell what is safe.
        if (data.type === 'working') {
          clearTimeout(timer)
          answered = data.id
        } else failed(new LeaseRefused(data.type))
      }
      acquire(name, asked, { signal: queue.signal }).then(got, failed)
      ask().catch(failed)
    })
  } finally {
    signal.removeEventListener('abort', stop)
    channel.close()
  }
}

/** Drive with a check right before every change to a file is sent. */
function beforeWrites(drive: Drive, check: () => unknown, signal?: AbortSignal): Drive {
  const until = (attempt: AbortSignal) => untilAny(attempt, signal)
  return Object.create(drive, {
    upload: {
      value: (...[file, attempt, progress]: Parameters<Drive['upload']>) => drive.upload({
        ...file,
        async beforeSend() {
          await file.beforeSend?.()
          await check()
        },
      }, until(attempt), progress),
    },
    update: {
      async value(...[file, change, attempt]: Parameters<Drive['update']>) {
        await check()
        return drive.update(file, change, until(attempt))
      },
    },
  })
}

/** Drive as the editing tab may use it: changes stop when it loses the lease, checked again right before they are sent. */
export const leasedDrive = (drive: Drive, lease: EditLease) => beforeWrites(drive, lease.check, lease.signal)

/** The same workspace, and whether a change was sent through it. If that then fails without an answer, Drive may have it. */
export function trackWrites<W extends { drive: Drive }>(workspace: W) {
  let sent = false
  const drive = beforeWrites(workspace.drive, () => { sent = true })
  return { workspace: Object.create(workspace, { drive: { value: drive } }) as W, sent: () => sent }
}

/** The workspace with Drive as the editing tab may use it. Without a lease, as it is. */
export const leasedWorkspace = <W extends { drive: Drive }>(workspace: W, lease?: EditLease): W =>
  lease ? Object.create(workspace, { drive: { value: leasedDrive(workspace.drive, lease) } }) : workspace
