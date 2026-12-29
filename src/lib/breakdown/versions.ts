import { same } from '../local/localRecords'
import { formatTime } from '../video/time'
import type { Breakdown, Segment, VideoRef } from './types'
import { breakdownTitle, segmentTitle } from '../wording'

/** What one version says about something that isn't the same in the other one, as text for the user. */
interface Said { what: string; is: string }
export interface Difference { first: Said; second: Said }

const nothing = '—'
const video = (of: VideoRef | null) => !of ? 'No Video' : of.kind === 'local' ? of.fileName : 'Drive Video ' + of.id
const cut = ({ timestamp }: Segment) => timestamp === null ? 'No Cut' : formatTime(timestamp)
/** What a Segment holds besides its name. */
const parts: { name: string; of: (segment: Segment) => string; empty: (segment: Segment) => boolean }[] = [
  { name: 'notes', of: segment => segment.notes, empty: segment => !segment.notes },
  { name: 'leaders', of: segment => segment.leaders, empty: segment => !segment.leaders },
  { name: 'followers', of: segment => segment.followers, empty: segment => !segment.followers },
  { name: 'Cut', of: cut, empty: segment => segment.timestamp === null },
]
const capital = (text: string) => text[0].toUpperCase() + text.slice(1)

/** What tells two versions of a Breakdown apart, so that the user can choose one. */
export function differences(first: Breakdown, second: Breakdown): Difference[] {
  const found: Difference[] = []
  const add = (what: [first: string, second: string], a: string, b: string) =>
    found.push({ first: { what: what[0], is: a || nothing }, second: { what: what[1], is: b || nothing } })
  const compare = (what: string | [string, string], a: string, b: string) => { if (a !== b) add(typeof what === 'string' ? [what, what] : what, a, b) }
  compare('Name', breakdownTitle(first.title), breakdownTitle(second.title))
  compare('Description', first.description, second.description)
  compare('Song', first.song, second.song)
  compare('BPM', String(first.bpm ?? ''), String(second.bpm ?? ''))
  compare('Video', video(first.video), video(second.video))

  /** Segments with the same name, in either version. A name alone doesn't say which of them is meant. */
  const alike = (segment: Segment) => [first, second].map(({ patterns: segments }) => segments.filter(other => segmentTitle(other.title) === segmentTitle(segment.title)))
  const repeats = (segment: Segment) => alike(segment).some(segments => segments.length > 1)
  /** Its name, and its place in that version if the name repeats. */
  const named = (segment: Segment, { patterns: segments }: Breakdown) =>
    '“' + segmentTitle(segment.title) + '”' + (repeats(segment) ? ' (Segment ' + (segments.indexOf(segment) + 1) + ')' : '')
  const holds = (segment: Segment, which = parts) => which.filter(({ empty }) => !empty(segment)).map(({ name, of }) => capital(name) + ': ' + of(segment))

  const others = new Map(second.patterns.map(segment => [segment.id, segment]))
  // One that would go is shown with all it has.
  const here = (segment: Segment) => ['In this version', ...holds(segment)].join('\n')
  const missing = 'Not in this version'
  for (const segment of first.patterns) {
    const other = others.get(segment.id)
    if (!other) {
      add([named(segment, first), '“' + segmentTitle(segment.title) + '”'], here(segment), missing)
      continue
    }
    const names: [string, string] = [named(segment, first), named(other, second)]
    compare(repeats(segment) || repeats(other) ? names.map(name => 'Name of ' + name) as [string, string] : 'Segment name', segmentTitle(segment.title), segmentTitle(other.title))
    for (const { name, of } of parts) compare([names[0] + ' ' + name, names[1] + ' ' + name], of(segment), of(other))
  }
  const ids = new Set(first.patterns.map(segment => segment.id))
  for (const segment of second.patterns) {
    if (!ids.has(segment.id)) add(['“' + segmentTitle(segment.title) + '”', named(segment, second)], missing, here(segment))
  }

  const order = (of: Breakdown, also: Breakdown) => of.patterns.filter(({ id }) => also.patterns.some(segment => segment.id === id))
  const [a, b] = [order(first, second), order(second, first)]
  if (!same(a.map(({ id }) => id), b.map(({ id }) => id))) {
    /** With whatever isn't the same in all that share its name. */
    const line = (segment: Segment) => {
      const group = alike(segment).flat()
      const telling = repeats(segment) ? parts.filter(({ of }) => new Set(group.map(of)).size > 1) : []
      return [segmentTitle(segment.title), ...holds(segment, telling)].join(' · ')
    }
    const lines = (segments: Segment[], of: Breakdown) => segments.map(segment => of.patterns.indexOf(segment) + 1 + '. ' + line(segment)).join('\n')
    compare('Order of Segments', lines(a, first), lines(b, second))
  }
  return found
}
