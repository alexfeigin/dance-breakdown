import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { folderHover, openDelay } from '../folderHover'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const folder = (path: string) => ({ key: path, path })

it('a resting pointer opens one folder, not a chain', async () => {
  const open = vi.fn()
  const hover = folderHover<string>(open)
  const wait = () => vi.advanceTimersByTimeAsync(openDelay)
  hover.move({ x: 10, y: 10 }, folder('Course'))
  await vi.advanceTimersByTimeAsync(openDelay - 1)
  expect(open).not.toHaveBeenCalled()
  await wait()
  expect(open.mock.calls).toEqual([['Course']])
  // Another folder is now under the pointer, which trembles.
  expect(hover.move({ x: 10, y: 10 }, folder('Week 1'))).toBeUndefined()
  expect(hover.move({ x: 13, y: 12 }, folder('Week 1'))).toBeUndefined()
  await wait()
  expect(open).toHaveBeenCalledOnce()
  // Moved on purpose, it opens the next one. Leaving in time doesn't.
  hover.move({ x: 30, y: 10 }, folder('Week 1'))
  await wait()
  expect(open).toHaveBeenLastCalledWith('Week 1')
  hover.move({ x: 60, y: 10 }, folder('Day 1'))
  hover.move({ x: 90, y: 10 })
  await wait()
  // Neither does a folder that scrolls under a pointer at rest, but it takes a drop.
  hover.move({ x: 90, y: 10 }, folder('Day 2'))
  await wait()
  expect(open).toHaveBeenCalledTimes(2)
  expect(hover.drop()).toEqual({ into: 'Day 2', settled: true })
})
