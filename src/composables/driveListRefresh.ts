import { ref } from 'vue'
import { newestOnly } from '../lib/signals'
import { tellWhile } from './messages'

/**
 * Brings a list of the workspace up to date. Its tiles come from this browser until Drive answers, and a failed answer
 * leaves them alone. That is told while `showing` such an older list. Without one, its place on the page says it.
 */
export function useDriveListRefresh(ask: (attempt: AbortSignal) => Promise<void>, { failed, showing, lapsed, signal, accountSignal, key }: {
  failed: string
  showing(): boolean
  lapsed(): boolean
  signal: AbortSignal
  accountSignal: AbortSignal
  key: string
}) {
  const problem = ref('')
  tellWhile(() => problem.value && showing() ? problem.value : '', () => ({ tone: 'warning', signal: accountSignal }), { key })
  const attempts = newestOnly()
  async function refresh() {
    if (lapsed()) return
    const attempt = attempts.begin(signal)
    problem.value = ''
    try {
      await ask(attempt)
    } catch {
      if (!attempt.aborted) problem.value = failed
    }
  }
  return { problem, refresh, stop: attempts.end }
}
