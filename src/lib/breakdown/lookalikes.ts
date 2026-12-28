import type { Breakdown } from './types'
import { breakdownTitle, count, segmentTitle } from '../wording'

/** Segments that a tile lists before "+ 2 more". */
export const listedSegments = 4

/** The name a tile shows. Without a title it is the file name, if there is one. */
export const tileTitle = (title = '', fileName?: string) => breakdownTitle(title.trim() ? title : fileName)

/** The file name, if a tile shows it below the title because it says something else. */
export function differentFileName(fileName: string | undefined, title: string) {
  return fileName && title.trim() && fileName !== title && fileName !== title + '.breakdown' ? fileName : undefined
}

export interface Tile { id: string; fileName: string; breakdown: Breakdown }

/** Extra spaces and line breaks don't show. */
const visible = (text: string) => text.replace(/\s+/g, ' ').trim()
/** How many characters of a text that is cut off show in the narrowest tile, even wide ones and beside a tempo. */
const shown = { song: 12, description: 20 }

/** What a tile surely shows, apart from its date. Titles and file names wrap, so they show whole. */
function appearance({ fileName, breakdown: { title, song, bpm, description, video, patterns: segments } }: Tile) {
  return JSON.stringify([
    visible(tileTitle(title, fileName)), visible(differentFileName(fileName, title) ?? ''),
    visible(song).slice(0, shown.song), bpm, visible(description).slice(0, shown.description), video?.kind,
    segments.length, segments.slice(0, listedSegments).map(segment => visible(segmentTitle(segment.title))),
  ])
}

const details: Array<(breakdown: Breakdown) => string> = [
  ({ patterns: segments }) => {
    const cuts = segments.filter(segment => segment.timestamp != null).length
    return cuts ? count(cuts, 'Cut') : 'No Cuts'
  },
  ({ patterns: segments }) => {
    const annotated = segments.filter(segment => segment.notes.trim() || segment.leaders.trim() || segment.followers.trim()).length
    return annotated ? 'Notes on ' + count(annotated, 'Segment') : 'No notes'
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
