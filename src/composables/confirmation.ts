import { shallowRef } from 'vue'

interface Confirmation {
  title: string
  message: string
  action: string
  destructive?: boolean
  cancelLabel?: string
}

export const confirmation = shallowRef<Confirmation & { finish: (accepted: boolean) => void }>()

export function ask(options: Confirmation, signal?: AbortSignal) {
  if (signal?.aborted || confirmation.value) return Promise.resolve(false)
  return new Promise<boolean>(resolve => {
    const cancel = () => finish(false)
    function finish(accepted: boolean) {
      if (confirmation.value?.finish !== finish) return
      signal?.removeEventListener('abort', cancel)
      confirmation.value = undefined
      resolve(accepted)
    }
    confirmation.value = { ...options, finish }
    signal?.addEventListener('abort', cancel)
  })
}

export function confirmDelete(title: string) {
  return ask({
    title: 'Delete breakdown?',
    message: '“' + title + '” will be removed from this browser. This can’t be undone. Export a backup first if you want to keep it.',
    action: 'Delete breakdown',
    destructive: true,
  })
}
