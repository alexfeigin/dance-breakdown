import { expect, it } from 'vitest'
import { formatTime, parseTime } from '../video/time'

it('reads and writes times in every form people type', () => {
  const typed: Array<[string, number | null]> = [
    ['1:23', 83], ['01:02:03', 3723], ['83', 83], ['83s', 83], ['1m23s', 83], ['1h2m3s', 3723],
    ['01:23.45', 83.45], ['1:23.456', 83.46], ['83.25', 83.25], ['1m23.5s', 83.5], ['1:02:03.5', 3723.5],
    ['', null], ['abc', null], ['1:75', null], ['1.5:00', null],
  ]
  for (const [text, seconds] of typed) expect(parseTime(text), text).toBe(seconds)

  expect([0, 83.9, 59.999, 5999.99, 6000].map(seconds => formatTime(seconds)))
    .toEqual(['00:00.00', '01:23.90', '01:00.00', '99:59.99', '1:40:00.00'])
  // Without hundredths, as in the copied text.
  expect([83.9, 3723].map(seconds => formatTime(seconds, false))).toEqual(['1:23', '1:02:03'])
})
