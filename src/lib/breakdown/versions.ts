import { same } from '../local/localRecords'
import { formatTime } from '../video/time'
import type { Breakdown, Segment, VideoRef } from './types'
import { breakdownTitle, segmentTitle } from '../wording'

/** One thing that isn't the same in two versions of a Breakdown, as text for the user. */
export interface Difference { what: string; first: string; second: string }

const nothing = '—'
const video = (of: VideoRef | null) => !of ? 'No Video' : of.kind === 'local' ? of.fileName : 'Drive Video ' + of.id
const cut = ({ timestamp }: Segment) => timestamp === null ? 'No Cut' : formatTime(timestamp)

/** What tells two versions of a Breakdown apart, so that the user can choose one. */
export function differences(first: Breakdown, second: Breakdown): Difference[] {
  const found: Difference[] = []
  const compare = (what: string, a: string, b: string) => { if (a !== b) found.push({ what, first: a || nothing, second: b || nothing }) }
  compare('Name', breakdownTitle(first.title), breakdownTitle(second.title))
  compare('Description', first.description, second.description)
  compare('Song', first.song, second.song)
  compare('BPM', String(first.bpm ?? ''), String(second.bpm ?? ''))
  compare('Video', video(first.video), video(second.video))
  const others = new Map(second.patterns.map(segment => [segment.id, segment]))
  for (const segment of first.patterns) {
    const name = '“' + segmentTitle(segment.title) + '”'
    const other = others.get(segment.id)
    if (!other) {
      compare(name, 'In this version', 'Not in this version')
      continue
    }
    compare('Segment name', segmentTitle(segment.title), segmentTitle(other.title))
    compare(name + ' notes', segment.notes, other.notes)
    compare(name + ' leaders', segment.leaders, other.leaders)
    compare(name + ' followers', segment.followers, other.followers)
    compare(name + ' Cut', cut(segment), cut(other))
  }
  const ids = new Set(first.patterns.map(segment => segment.id))
  for (const segment of second.patterns) if (!ids.has(segment.id)) compare('“' + segmentTitle(segment.title) + '”', 'Not in this version', 'In this version')
  const order = (of: Breakdown, also: Breakdown) => of.patterns.filter(({ id }) => also.patterns.some(segment => segment.id === id))
  const [a, b] = [order(first, second), order(second, first)]
  if (!same(a.map(({ id }) => id), b.map(({ id }) => id))) {
    const names = (list: Segment[]) => list.map(({ title }) => segmentTitle(title)).join(', ')
    found.push({ what: 'Order of Segments', first: names(a), second: names(b) })
  }
  return found
}
