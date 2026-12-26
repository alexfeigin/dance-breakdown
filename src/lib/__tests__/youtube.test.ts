import { expect, it } from 'vitest'
import { canonicalYouTubeUrl, parseYouTube } from '../youtube'

it('recognizes every kind of YouTube link and nothing else', () => {
  const id = 'dQw4w9WgXcQ'
  const links: Array<[string, number | null]> = [
    [id, null],
    [`https://www.youtube.com/watch?v=${id}`, null],
    [`https://m.youtube.com/watch?v=${id}&t=1m5s`, 65],
    [`https://www.youtube.com/embed/${id}?start=10`, 10],
    [`youtube.com/shorts/${id}`, null],
    [`https://youtu.be/${id}?t=42`, 42],
  ]
  for (const [link, start] of links) expect(parseYouTube(link), link).toEqual({ videoId: id, start })
  for (const link of ['', 'not a url', 'https://vimeo.com/123', 'https://www.youtube.com/watch?v=short', `https://example.com/watch?v=${id}`]) {
    expect(parseYouTube(link), link).toBeNull()
  }
  // Stored in one form, with its start.
  expect(canonicalYouTubeUrl({ videoId: id, start: null })).toBe(`https://www.youtube.com/watch?v=${id}`)
  expect(canonicalYouTubeUrl({ videoId: id, start: 42 })).toBe(`https://www.youtube.com/watch?v=${id}&t=42s`)
})
