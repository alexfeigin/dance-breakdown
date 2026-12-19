import type { LibraryEntry, Pattern, Plan } from './types'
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

export function makePlan(fields: Partial<Omit<Plan, 'id' | 'createdAt' | 'updatedAt'>> = {}): Plan {
  const now = Date.now()
  return {
    id: newId(),
    title: fields.title ?? 'Untitled plan',
    description: fields.description ?? '',
    song: fields.song ?? '',
    bpm: fields.bpm ?? null,
    video: fields.video ?? null,
    patterns: fields.patterns ?? [],
    createdAt: now,
    updatedAt: now,
  }
}

/** The six-pattern routine from the original mockup. */
export const footworkPreset: PatternDraft[] = [
  { title: 'Starter step', notes: 'One-foot crawl.' },
  { title: 'Inside turn', notes: 'Delayed 1, tap-ball-change.\nFinish back-to-back.\nSyncopated kick-ball-change: & 5 & 6.' },
  {
    title: 'Sugar blues',
    notes:
      "Delayed 1, knee-ball-change.\nEnergy away rather than circular, to initiate a new pattern instead of creating swivel energy.\nFinish with leader's right to follower's left hand connection.",
  },
  { title: 'Free spin', notes: 'Free spin in place.\nOn 4, the leader moves away.\nSlide into anchor.' },
  { title: 'Underarm turn', notes: 'Syncopated ronde: step on 4 &, ronde on 5 &, point on 6.' },
  {
    title: 'Sugar tuck',
    notes: 'Double turn in place.\nOn the second turn, the follower stops facing away from the leader, creating opposition.\nEnd of sequence.',
  },
]

export function seedPlans(): Plan[] {
  return [
    makePlan({
      title: 'WCS Lesson Plan: Footwork Variations',
      description: 'Footwork variations layered onto a six-pattern routine.',
      patterns: footworkPreset.map(makePattern),
    }),
  ]
}

const libraryNames: [string, string][] = [
  ['Starter step', ''],
  ['Sugar push', '6-count. Compression on 3-4, anchor 5&6.'],
  ['Left side pass', '6-count. Follower passes on the leader\'s left side.'],
  ['Right side pass', '6-count. Follower passes on the leader\'s right side.'],
  ['Underarm turn', '6-count right side pass with a right turn for the follower.'],
  ['Inside turn', '6-count. Follower turns left (inside) under the joined hands.'],
  ['Outside turn', ''],
  ['Tuck turn', '6-count. Tuck on 3-4, follower turns right on 5-6.'],
  ['Sugar tuck', ''],
  ['Free spin', ''],
  ['Sugar blues', ''],
  ['Whip', '8-count. Rotating pattern, leader faces the follower on 3-4.'],
  ['Basket whip', ''],
  ['Reverse whip', ''],
  ['Inside roll', ''],
  ['Cradle', ''],
  ['Throwout', ''],
]

export function seedLibrary(): LibraryEntry[] {
  return libraryNames.map(([name, notes]) => ({ id: newId(), name, notes }))
}
