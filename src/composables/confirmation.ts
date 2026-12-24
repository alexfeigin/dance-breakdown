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

export const confirmation = shallowRef<Confirmation & { finish: (answer: Answer) => void }>()

export async function ask(options: Confirmation, signal?: AbortSignal) {
  return !!await askChoice(options, signal)
}

export function askChoice(options: Confirmation, signal?: AbortSignal) {
  if (signal?.aborted || confirmation.value) return Promise.resolve<Answer>(false)
  return new Promise<Answer>(resolve => {
    const cancel = () => finish(false)
    function finish(answer: Answer) {
      if (confirmation.value?.finish !== finish) return
      signal?.removeEventListener('abort', cancel)
      confirmation.value = undefined
      resolve(answer)
    }
    confirmation.value = { ...options, finish }
    signal?.addEventListener('abort', cancel)
  })
}

export function confirmDelete(title: string) {
  return ask({
    title: 'Delete Breakdown?',
    message: '“' + title + '” will be removed from this browser. This can’t be undone. Export a backup first if you want to keep it.',
    action: 'Delete Breakdown',
    destructive: true,
  })
}
