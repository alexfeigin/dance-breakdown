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

/** The footwork-variations routine every new browser starts with (from the author's own lesson). */
export const footworkPreset: PatternDraft[] = [
  {
    title: "Starter step",
    notes: "One-foot crawl.\nStep with toes point out, then heel, toe, collect\nFree leg can drag all the way through to collect so it stays active.",
    timestamp: 6,
  },
  {
    title: "Inside turn back to back",
    notes: "Delayed 1, tap-ball-change.\nWhen you're back-to-back make sure you maintain connection\nSyncopated kick-ball-change: & 5 & 6.\nManage the distance when you place your 6 to allow yourself to streach",
    timestamp: 8.75,
  },
  {
    title: "Sugar blues",
    notes: "Delayed 1, knee-ball-change.\nEnergy away rather than circular, to initiate a new pattern instead of creating swivel energy.\nBrush-ball-change going up, on the 4& prepare down so you can add level change up down on 5&6 \nFinish with leader's right to follower's left hand connection.",
    timestamp: 13,
  },
  {
    title: "Free spin",
    notes: "Free spin in place.\nOn 4, the leader moves away.\nSlide into anchor.",
    leaders: "Leader 1&2 regular free spin, then connection feeds back to make the follow spin in place, feels like throwing a frisbee\nFor the slide to anchor pick a spot diagonally away to prepare for underarm",
    followers: "In the spin in place, follower spins on one foot with knee up to the front, throw left hand up.\nWhen leader moves alone on 4, follower is quiet, no steps, you can close the legs together in prep for the next pattern, you can fill in the space with body movement or slow settle, but no steps.",
    timestamp: 17.25,
  },
  {
    title: "Underarm turn",
    notes: "On 4 we finish more face to face instead of the default facing our connection hand to prepare for the ronde. \nSyncopated ronde: step on 4 & cross behind to start the ronde , ronde on 5 &, point on 6 (do not fall on that leg only point).\n",
    timestamp: 21,
  },
  {
    title: "Sugar tuck",
    notes: "Double turn in place.\nOn the second turn, the follower stops facing away from the leader, creating opposition.\nEnd of sequence.",
    leaders: "Turn in place from sugar push, lead needs to be more circular and not linear so that the follower doesn't take a step back.",
    followers: "The turn happens on our right leg\nFollower doesn't throw herself back after opposition, build it and wait for the leader to respond ",
    timestamp: 25.25,
  },
]

export function seedPlans(): Plan[] {
  return [
    makePlan({
      title: "WCS Lesson Plan: Footwork Variations",
      description: "Footwork variations layered onto a pattern routine.",
      song: "Lucy The Tease - Allan Rayman",
      bpm: 89,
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
