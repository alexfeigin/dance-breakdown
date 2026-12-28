import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, clearMissed, dismiss, during, messages, missed, tell } from '../../composables/messages'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  ;[...messages].forEach(dismiss)
  clearMissed()
  vi.useRealTimers()
})
const texts = (list: typeof messages) => list.map(message => message.text)

it('shows several events at once, and keeps the problems that nobody touched', async () => {
  let finish!: () => void
  const upload = during('Uploading', () => new Promise<void>(resolve => { finish = resolve }))
  await vi.advanceTimersByTimeAsync(1000)
  tell('Turn was kept twice', { tone: 'warning' })
  tell('Spin was kept twice', { tone: 'warning' })
  tell('Copied')
  tell('Whip was not deleted', { tone: 'error' })
  tell('Anchor was not deleted', { tone: 'error', actions: [{ label: 'Retry', run: () => {} }] })
  expect(texts(messages)).toEqual(['Uploading', 'Turn was kept twice', 'Spin was kept twice', 'Copied', 'Whip was not deleted', 'Anchor was not deleted'])

  // The same again doesn't pile up. Work stays for as long as it takes, and what the user dealt with wasn't missed.
  tell('Whip was not deleted', { tone: 'error' })
  dismiss(messages.find(message => message.text === 'Spin was kept twice')!)
  const retry = messages.find(message => message.actions.length)!
  await act(retry, retry.actions[0])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(texts(messages)).toEqual(['Uploading'])
  expect(texts(missed)).toEqual(['Whip was not deleted', 'Turn was kept twice'])
  finish()
  await upload
  await vi.advanceTimersByTimeAsync(5000)
  expect(messages).toEqual([])
})
