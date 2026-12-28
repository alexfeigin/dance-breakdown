import { shallowRef } from 'vue'

interface Confirmation {
  title: string
  message: string
  action: string
  destructive?: boolean
  cancelLabel?: string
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
}
export const confirmation = shallowRef<Open>()
let opened = 0

export async function ask(options: Confirmation, signal?: AbortSignal) {
  return !!await askChoice(options, signal)
}

/** A second question is dropped while one is open. */
export async function askChoice(options: Confirmation, signal?: AbortSignal): Promise<Answer> {
  if (confirmation.value || signal?.aborted) return false
  return new Promise<Answer>(resolve => {
    const cancel = () => finish(false)
    function finish(answer: Answer) {
      if (confirmation.value?.finish !== finish) return
      signal?.removeEventListener('abort', cancel)
      confirmation.value = undefined
      resolve(answer)
    }
    confirmation.value = { ...options, id: ++opened, finish }
    signal?.addEventListener('abort', cancel)
  })
}
