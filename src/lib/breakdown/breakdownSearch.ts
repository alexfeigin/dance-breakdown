import type { Breakdown } from './types'

/** Whether a Breakdown matches a search. A file whose content hasn't been read matches by name only. */
export function matchesSearch(search: string, breakdown?: Breakdown | null, fileName = '') {
  const query = search.trim().toLowerCase()
  const texts = [fileName, ...(breakdown
    ? [breakdown.title, breakdown.description, breakdown.song, ...breakdown.patterns.map(segment => segment.title)] : [])]
  return !query || texts.some(text => text.toLowerCase().includes(query))
}
