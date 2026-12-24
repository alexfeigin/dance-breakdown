import type { Breakdown } from './types'

/** Patterns that a tile lists before "+ 2 more". */
export const listedPatterns = 4

/** The file name, if a tile shows it below the title because it says something else. */
export function differentFileName(fileName: string | undefined, title: string) {
  return fileName && title && fileName !== title && fileName !== title + '.breakdown' ? fileName : undefined
}

export interface Tile { id: string; fileName: string; breakdown: Breakdown }

const count = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`

/** Extra spaces and line breaks don't show. */
const visible = (text: string) => text.replace(/\s+/g, ' ').trim()
/** How many characters of a text that is cut off show in the narrowest tile, even wide ones and beside a tempo. */
const shown = { song: 12, description: 20 }

/** What a tile surely shows, apart from its date. Titles and file names wrap, so they show whole. */
function appearance({ fileName, breakdown: { title, song, bpm, description, video, patterns } }: Tile) {
  return JSON.stringify([
    visible(title || fileName), visible(differentFileName(fileName, title) ?? ''),
    visible(song).slice(0, shown.song), bpm, visible(description).slice(0, shown.description), video?.kind,
    patterns.length, patterns.slice(0, listedPatterns).map(segment => visible(segment.title)),
  ])
}

const details: Array<(breakdown: Breakdown) => string> = [
  ({ patterns }) => {
    const cuts = patterns.filter(segment => segment.timestamp != null).length
    return cuts ? count(cuts, 'Cut') : 'No Cuts'
  },
  ({ patterns }) => {
    const annotated = patterns.filter(segment => segment.notes.trim() || segment.leaders.trim() || segment.followers.trim()).length
    return annotated ? 'Notes on ' + count(annotated, 'pattern') : 'No notes'
  },
]

function groups(tiles: Tile[], key: (tile: Tile) => string) {
  const result = new Map<string, Tile[]>()
  for (const tile of tiles) result.set(key(tile), [...result.get(key(tile)) ?? [], tile])
  return [...result.values()]
}

/**
 * A line for each tile that looks like another one, by ID, so that no two of them say the same.
 * It names what differs. Tiles without such a difference are numbered, the oldest first.
 */
export function tellApart(tiles: Tile[]) {
  const lines = new Map<string, string>()
  for (const alike of groups(tiles, appearance)) {
    if (alike.length < 2) continue
    const useful = details.filter(detail => new Set(alike.map(tile => detail(tile.breakdown))).size > 1)
    const describe = (tile: Tile) => useful.map(detail => detail(tile.breakdown)).join(' · ')
    for (const same of groups(alike, describe)) {
      same.sort((a, b) => a.breakdown.createdAt - b.breakdown.createdAt || (a.id < b.id ? -1 : 1))
      same.forEach((tile, index) => lines.set(tile.id,
        [describe(tile), same.length > 1 && `${index + 1} of ${same.length} alike`].filter(Boolean).join(' · ')))
    }
  }
  return lines
}
