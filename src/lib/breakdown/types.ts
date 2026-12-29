import type { DeepReadonly } from 'vue'

export interface DriveReference { id: string; resourceKey?: string }

export type VideoRef =
  | ({ kind: 'drive' } & DriveReference)
  | { kind: 'local'; fileName: string }

export interface Segment {
  id: string
  title: string
  notes: string
  leaders: string
  followers: string
  /** Seconds into the Breakdown's Video where this Segment starts. */
  timestamp: number | null
}

export interface Breakdown {
  id: string
  /**
   * The Breakdown's URL key, made from its title the first time it is named and kept after
   * that (it can be edited by hand). Unique, ignoring case. Null until named: the URL uses `id`.
   */
  slug: string | null
  /**
   * The folder of a Local Breakdown, from the top level down. Left out at the top level. It belongs to
   * this browser: a Drive document or a single exported Breakdown never contains it.
   */
  folder?: string[]
  title: string
  description: string
  /** The song the sequence is choreographed to, e.g. "Leave the Door Open – Silk Sonic". */
  song: string
  /** Tempo of the song in beats per minute. */
  bpm: number | null
  video: VideoRef | null
  patterns: Segment[]
  createdAt: number
  updatedAt: number
}

/**
 * To show or read. It can't be passed to what takes a `Breakdown` or an array of Segments to change. TypeScript does let a
 * single read-only Segment through as a `Segment`, so a function that only reads one takes a `ReadonlySegment`.
 */
export type ReadonlyBreakdown = DeepReadonly<Breakdown>
export type ReadonlySegment = DeepReadonly<Segment>

/** Cutting sets start times, and adds Segments or takes them away again. Everything else in a Segment stays. */
export type CutSegment = Readonly<Omit<Segment, 'timestamp'>> & Pick<Segment, 'timestamp'>

/** A move in the Move Library: a reusable name for Segments. Notes belong to a Segment, never to the library. */
export interface Move {
  id: string
  name: string
}
