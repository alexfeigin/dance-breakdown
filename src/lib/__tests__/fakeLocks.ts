import { vi } from 'vitest'

interface Held { name: string; clientId: string; end: (stolen: boolean) => void }
interface Waiting { name: string; grant: () => void }

/**
 * Web Locks and BroadcastChannel shared by several tabs in one test. `use(tab)`
 * says which tab the next calls come from. A frozen tab hears nothing, not even
 * that its lock was stolen, until it wakes.
 */
export function fakeLocks() {
  const held = new Map<string, Held>()
  const queue: Waiting[] = []
  const frozen = new Map<string, Array<() => void>>()
  const channels = new Set<Channel>()
  let tab = 'a'
  const deliver = (to: string, event: () => void) => {
    const later = frozen.get(to)
    if (later) later.push(event)
    else void Promise.resolve().then(event)
  }
  const next = (name: string) => {
    if (held.has(name)) return
    const index = queue.findIndex(item => item.name === name)
    if (index >= 0) queue.splice(index, 1)[0].grant()
  }

  class Channel {
    onmessage?: (event: { data: unknown }) => void
    readonly tab = tab
    constructor(readonly name: string) { channels.add(this) }
    postMessage(data: unknown) {
      for (const other of channels) {
        if (other !== this && other.name === this.name) deliver(other.tab, () => { if (channels.has(other)) other.onmessage?.({ data }) })
      }
    }
    close() { channels.delete(this) }
  }

  const locksOf = (clientId: string) => ({
    request(name: string, options: LockOptions | ((lock: object) => unknown), callback?: (lock: object | null) => unknown) {
      const run = (callback ?? options) as (lock: object | null) => unknown
      const { ifAvailable, steal, signal } = callback ? options as LockOptions : {}
      return new Promise((resolve, reject) => {
        const grant = () => {
          signal?.removeEventListener('abort', abort)
          const lock: Held = {
            name, clientId, end: stolen => {
              if (held.get(name) === lock) held.delete(name)
              if (stolen) deliver(clientId, () => reject(new DOMException('Stolen', 'AbortError')))
              else next(name)
            },
          }
          held.set(name, lock)
          deliver(clientId, () => Promise.resolve(run({ name })).then(result => {
            if (held.get(name) === lock) lock.end(false)
            resolve(result)
          }, reject))
        }
        const waiting = { name, grant }
        const abort = () => {
          if (queue.includes(waiting)) queue.splice(queue.indexOf(waiting), 1)
          reject(signal!.reason)
        }
        if (steal) {
          held.get(name)?.end(true)
          grant()
        } else if (!held.has(name)) grant()
        else if (ifAvailable) resolve(run(null))
        else {
          queue.push(waiting)
          signal?.addEventListener('abort', abort)
        }
      })
    },
    query: async () => ({ held: [...held.values()].map(({ name, clientId }) => ({ name, clientId })), pending: [] }),
  })
  const all = new Map<string, ReturnType<typeof locksOf>>()
  vi.stubGlobal('BroadcastChannel', Channel)

  return {
    held,
    use(name: string) {
      tab = name
      if (!all.has(name)) all.set(name, locksOf(name))
      vi.stubGlobal('navigator', { locks: all.get(name) })
    },
    freeze: (name: string) => void frozen.set(name, []),
    wake(name: string) {
      const events = frozen.get(name) ?? []
      frozen.delete(name)
      events.forEach(event => deliver(name, event))
    },
    /** The browser frees everything a closed tab held. */
    close(name: string) {
      for (const channel of channels) if (channel.tab === name) channels.delete(channel)
      for (const lock of [...held.values()]) if (lock.clientId === name) lock.end(false)
    },
  }
}
