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

/** A move in the Move Library: a reusable name for Segments. Notes belong to a Segment, never to the library. */
export interface Move {
  id: string
  name: string
}
