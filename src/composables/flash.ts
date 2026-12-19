import { ref } from 'vue'

/** A short-lived status message shown in the app header. */
export const flashMessage = ref('')
let timer: ReturnType<typeof setTimeout> | undefined

export function flash(message: string, ms = 2400) {
  clearTimeout(timer)
  flashMessage.value = message
  timer = setTimeout(() => (flashMessage.value = ''), ms)
}
