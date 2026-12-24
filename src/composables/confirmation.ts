import { shallowRef } from 'vue'

interface Confirmation {
  title: string
  message: string
  action: string
  destructive?: boolean
  cancelLabel?: string
  /** Nothing to decide: `action` only closes it. */
  acknowledge?: boolean
  /** One must be selected before the action can be used. */
  choices?: { value: string; label: string; detail: string }[]
  /** A second way to go on. */
  alternative?: string
}
/** Cancelled, or how the user went on, with the choice selected. */
type Answer = false | { alternative: boolean; choice?: string }

interface Open extends Confirmation {
  id: number
  finish: (answer: Answer) => void
  closed: Promise<unknown>
}
export const confirmation = shallowRef<Open>()
let opened = 0

export async function ask(options: Confirmation, signal?: AbortSignal) {
  return !!await askChoice(options, signal)
}

/**
 * A second question is dropped while one is open. A message is never lost, and answers
 * nothing: it waits for whatever is open, and a question waits for it.
 */
export async function askChoice(options: Confirmation, signal?: AbortSignal): Promise<Answer> {
  while (confirmation.value && !signal?.aborted) {
    if (!options.acknowledge && !confirmation.value.acknowledge) return false
    await Promise.race([confirmation.value.closed, ...signal ? [aborted(signal)] : []])
  }
  if (signal?.aborted) return false
  const answer = new Promise<Answer>(resolve => {
    let closed = () => {}
    const cancel = () => finish(false)
    function finish(answer: Answer) {
      if (confirmation.value?.finish !== finish) return
      signal?.removeEventListener('abort', cancel)
      confirmation.value = undefined
      closed()
      resolve(answer)
    }
    confirmation.value = { ...options, id: ++opened, finish, closed: new Promise<void>(done => { closed = done }) }
    signal?.addEventListener('abort', cancel)
  })
  return answer
}

const aborted = (signal: AbortSignal) => new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))

/** For a failure that stopped what the user just asked for, wherever they are in the page. */
export function tell(title: string, message: string) {
  return ask({ title, message, action: 'OK', acknowledge: true })
}

export function confirmDelete(title: string) {
  return ask({
    title: 'Delete Breakdown?',
    message: '“' + title + '” will be removed from this browser. This can’t be undone. Export a backup first if you want to keep it.',
    action: 'Delete Breakdown',
    destructive: true,
  })
}
