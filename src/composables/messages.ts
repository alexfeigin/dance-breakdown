import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import { shallowReactive, watch } from 'vue'
import { about } from '../lib/wording'

/*
 * The one way to tell the user that something happened. Messages float over every page and leave by themselves.
 * Problems that nobody touched go to the drawer of missed messages. What this module says, it says in `AppMessages.vue`.
 */

/** `error`: it didn't work. `warning`: nothing failed for good, but the user should know. `info`: an outcome. */
export type Tone = 'error' | 'warning' | 'info'

export interface Action {
  label: string
  icon?: IconDefinition
  /** The message stays until this is done, and also afterwards if the result is `false`. It reports its own failure, because only it knows why. */
  run: () => unknown
}
interface Options {
  tone?: Tone
  actions?: Action[]
  /** Ctrl+Z does the first action too. */
  undo?: boolean
  /**
   * The message goes when this ends, from the drawer too, and isn't shown if it already has. One that names someone's
   * Drive files needs their `Workspace.accountSignal`, or `Workspace.signal` if its action needs the connection.
   */
  signal?: AbortSignal
  /** The message is gone from the screen, whatever the reason. */
  ended?: () => void
}

export interface Message {
  readonly id: number
  text: string
  tone: Tone
  /** Work that this message is about: under way, or just done. */
  progress?: 'busy' | 'done'
  actions: Action[]
  /** One of its actions runs. */
  acting: boolean
  undo: boolean
}
interface Shown extends Message {
  ended?: () => void
  /** The user did something with it, so it can't have been missed. */
  noticed: boolean
  /** Time left on screen, in ms. `since`: when the timer started. */
  left: number
  since: number
  timer?: ReturnType<typeof setTimeout>
  /** More is being found out about it. */
  waiting: boolean
  /** Stop listening to `signal`. */
  release: () => void
}

/** On screen, oldest first. */
export const messages: readonly Message[] = shallowReactive<Shown[]>([])
/** Errors and warnings that left without the user doing anything with them, newest first. Only in this tab, never stored. */
export const missed: readonly Message[] = shallowReactive<Shown[]>([])
const shown = messages as Shown[]
const drawer = missed as Shown[]
const drawerSize = 30

/** Starting values, to tune after use. A long text gets the time it takes to read. */
const seconds = { info: 5, warning: 10, error: 10, action: 10, done: 1.5, beforeWork: 0.3 }
const readingTime = (text: string) => 2 + text.length * 0.06

/** Why every countdown waits: the pointer or the focus is on the messages, or nobody can see the page. */
const holds = new Set<string>()
export function hold(reason: string) {
  if (holds.has(reason)) return
  holds.add(reason)
  shown.forEach(pause)
}
export function release(reason: string) {
  if (holds.delete(reason)) shown.forEach(count)
}
if (typeof document !== 'undefined') {
  const look = () => document.hidden ? hold('hidden') : release('hidden')
  document.addEventListener('visibilitychange', look)
  look()
}

function pause(message: Shown) {
  if (!message.timer) return
  clearTimeout(message.timer)
  message.timer = undefined
  message.left -= Date.now() - message.since
}
function count(message: Shown) {
  if (message.timer || holds.size || message.waiting || message.acting || message.progress === 'busy') return
  message.since = Date.now()
  message.timer = setTimeout(() => {
    message.timer = undefined
    if (message.tone !== 'info' && !message.noticed) miss(message)
    leave(message)
  }, message.left)
}
function take(list: Shown[], message: Shown) {
  const index = list.indexOf(message)
  if (index < 0) return false
  list.splice(index, 1)
  return true
}
function leave(message: Shown) {
  pause(message)
  if (!take(shown, message)) return
  if (!drawer.includes(message)) message.release()
  message.ended?.()
}
function miss(message: Shown) {
  drawer.unshift(message)
  drawer.splice(drawerSize).forEach(old => old.release())
}
/** Gone everywhere, such as when the problem is solved. */
function withdraw(message: Shown) {
  take(drawer, message)
  leave(message)
  message.release()
}

function add(text: string, { tone = 'info', actions = [], undo = false, signal, ended }: Options, progress?: 'busy') {
  const message: Shown = shallowReactive<Shown>({
    id: ++added, text, tone, actions, undo, progress, ended, acting: false, noticed: false, waiting: false,
    left: 1000 * Math.max(actions.length ? seconds.action : seconds[tone], readingTime(text)), since: 0, release: () => {},
  })
  if (signal?.aborted) {
    ended?.()
    return message
  }
  // The same thing again replaces what was said before. Something that can be acted on is always its own event.
  const same = (other: Shown) => other.text === text && other.tone === tone && !other.actions.length && !other.progress
  if (!actions.length && !progress) [...shown, ...drawer].filter(same).forEach(withdraw)
  if (signal) {
    const over = () => withdraw(message)
    signal.addEventListener('abort', over, { once: true })
    message.release = () => signal.removeEventListener('abort', over)
  }
  shown.push(message)
  count(message)
  return message
}
let added = 0

/** Tell the user that something happened. About a problem, also say what the app does about it. */
export function tell(text: string, options: Options = {}) {
  const message = add(text, options)
  return {
    /** It is no longer true. */
    withdraw: () => withdraw(message),
    /** Say more once it is known. The countdown waits for that. */
    async follow(more: Promise<string | undefined>) {
      pause(message)
      message.waiting = true
      const text = await more.catch(() => undefined)
      if (text) message.text += ' ' + text
      message.waiting = false
      if (shown.includes(message)) count(message)
    },
  }
}

const lasting = new Map<string, { text: string; withdraw: () => void }>()
/**
 * Tell about a state for as long as it lasts, such as a save that keeps failing: once for each `text`, and
 * nothing more, also in the drawer, when it is over. Empty means that there is nothing to tell right now.
 * `lasts`: whether it goes on while there is no text, such as during the next try.
 * `key`: what it is about, if a page tells it. When that page opens again, it takes over what it told before.
 */
export function tellWhile(text: () => string, options: () => Options & { about?: string }, { lasts = () => false, key }: { lasts?: () => boolean; key?: string } = {}) {
  let told = key ? lasting.get(key) : undefined
  let repeat = false
  watch(() => [text(), !!text() || lasts()] as const, ([now, going]) => {
    if ((now === told?.text && !repeat) || (!now && going)) return
    repeat = false
    told?.withdraw()
    told = undefined
    if (now) {
      const { about: name, ...rest } = options()
      told = { text: now, ...tell(name ? about(name, now) : now, rest) }
    }
    if (key && told) lasting.set(key, told)
    else if (key) lasting.delete(key)
  }, { immediate: true })
  /** The user asked for another try, so the same answer is news again. */
  return { again: () => { repeat = true } }
}

/**
 * Show that long work goes on, for exactly as long as it does. What came of it is for `tell`.
 * Work that is over right away shows nothing. If its result is `false`, it was given up.
 */
export async function during<T>(
  text: string, work: (report: (text: string) => void) => Promise<T>, options: Pick<Options, 'actions' | 'signal'> = {},
): Promise<T> {
  let message: Shown | undefined
  const late = setTimeout(() => { message = add(text, options, 'busy') }, seconds.beforeWork * 1000)
  try {
    const result = await work(now => {
      text = now
      if (message) message.text = now
    })
    if (!message) return result
    if (result === false) {
      withdraw(message)
      return result
    }
    message.progress = 'done'
    message.actions = []
    message.left = 1000 * seconds.done
    if (shown.includes(message)) count(message)
    return result
  } catch (cause) {
    if (message) withdraw(message)
    throw cause
  } finally {
    clearTimeout(late)
  }
}

/* ---------- what the user does with a message ---------- */
export function notice(message: Message) {
  (message as Shown).noticed = true
}
export function dismiss(message: Message) {
  withdraw(message as Shown)
}
export function clearMissed() {
  [...drawer].forEach(withdraw)
}
export async function act(message: Message, action: Action) {
  if (message.acting) return
  notice(message)
  message.acting = true
  pause(message as Shown)
  let stays = false
  try {
    stays = await action.run() === false
  } finally {
    message.acting = false
    // Cancelling long work isn't the end of it. That comes from the work itself.
    if (!message.progress && !stays) withdraw(message as Shown)
    else if (messages.includes(message)) count(message as Shown)
  }
}
/** Undo what was done last, if its message still offers that. Returns whether there was anything to undo. */
export function undoLast() {
  const last = [...messages].reverse().find(message => message.undo && !message.acting)
  if (last) void act(last, last.actions[0])
  return !!last
}
