import type { Move, Segment, Breakdown } from './types'
import { clone } from '../clone'
import { newId } from '../ids'
import { breakdownTitle } from '../wording'
import { isNamed } from './slug'

type SegmentDraft = Partial<Omit<Segment, 'id'>> & { title: string }

export function makeSegment(draft: SegmentDraft = { title: 'New Segment' }): Segment {
  return {
    id: newId(),
    title: draft.title,
    notes: draft.notes ?? '',
    leaders: draft.leaders ?? '',
    followers: draft.followers ?? '',
    timestamp: draft.timestamp ?? null,
  }
}

export function copySegment(segment: Segment): Segment {
  return { ...clone(segment), id: newId() }
}

export function segmentFromMove(entry: Move): Segment {
  return makeSegment({ title: entry.name })
}

export function makeBreakdown(fields: Partial<Omit<Breakdown, 'id' | 'createdAt' | 'updatedAt'>> = {}): Breakdown {
  const now = Date.now()
  return {
    id: newId(),
    slug: fields.slug ?? null,
    ...(fields.folder?.length && { folder: [...fields.folder] }),
    title: fields.title ?? breakdownTitle(),
    description: fields.description ?? '',
    song: fields.song ?? '',
    bpm: fields.bpm ?? null,
    video: fields.video ?? null,
    patterns: fields.patterns ?? [],
    createdAt: now,
    updatedAt: now,
  }
}

/** The same content under new identities, so neither Breakdown can be mistaken for the other. Without its folder. */
export function copyContent(source: Breakdown, changes: Partial<Pick<Breakdown, 'title' | 'video' | 'folder'>> = {}): Breakdown {
  const { title, description, song, bpm, video, patterns: segments } = source
  return makeBreakdown({
    title, description, song, bpm, video: video && { ...video },
    patterns: segments.map(segment => ({ ...segment, id: newId() })),
    ...changes,
  })
}

/** Whether the user entered anything. The title it starts with and the Drive Video it began with, by its ID, don't count. */
export function hasInput({ title, description, song, bpm, video, patterns: segments }: Breakdown, begunWith?: string) {
  return isNamed(title) || !!description.trim() || !!song.trim() || bpm !== null || !!segments.length
    || (video?.kind === 'drive' ? video.id : video?.fileName) !== begunWith
}

/** What **Duplicate** makes. */
export const duplicateContent = (source: Breakdown, folder?: string[]) => copyContent(source, { title: breakdownTitle(source.title) + ' (copy)', folder })

const libraryNames = [
  'Starter step',
  'Sugar push',
  'Left side pass',
  'Right side pass',
  'Underarm turn',
  'Inside turn',
  'Outside turn',
  'Tuck turn',
  'Sugar tuck',
  'Free spin',
  'Sugar blues',
  'Whip',
  'Basket whip',
  'Reverse whip',
  'Inside roll',
  'Cradle',
  'Throwout',
]

export function seedLibrary(): Move[] {
  return libraryNames.map(name => ({ id: newId(), name }))
}
