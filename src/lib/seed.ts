import type { LibraryEntry, Pattern, Breakdown } from './types'
import { newId } from './ids'

type PatternDraft = Partial<Omit<Pattern, 'id'>> & { title: string }

export function makePattern(draft: PatternDraft = { title: 'New pattern' }): Pattern {
  return {
    id: newId(),
    title: draft.title,
    notes: draft.notes ?? '',
    leaders: draft.leaders ?? '',
    followers: draft.followers ?? '',
    timestamp: draft.timestamp ?? null,
  }
}

export function makeBreakdown(fields: Partial<Omit<Breakdown, 'id' | 'createdAt' | 'updatedAt'>> = {}): Breakdown {
  const now = Date.now()
  return {
    id: newId(),
    slug: fields.slug ?? null,
    ...(fields.folder?.length && { folder: [...fields.folder] }),
    title: fields.title ?? 'Untitled breakdown',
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
  const { title, description, song, bpm, video, patterns } = source
  return makeBreakdown({
    title, description, song, bpm, video: video && { ...video },
    patterns: patterns.map(segment => ({ ...segment, id: newId() })),
    ...changes,
  })
}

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

export function seedLibrary(): LibraryEntry[] {
  return libraryNames.map(name => ({ id: newId(), name }))
}
