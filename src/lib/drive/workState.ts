import type { VideoChoice } from './driveCopy'
import type { Destination } from './driveFolders'
import type { Claim } from './driveOnce'
import type { DriveReference } from '../breakdown/types'

/*
 * Work with Drive that a lost answer, a closed tab or an expired connection can interrupt, and what leads from each
 * state to the next. There is one record for each thing that is worked on, and `workStore.ts` keeps it in this browser.
 *
 *   nothing ──begin──▶ going ──progress──▶ going: every ID is stored before anything is sent with it
 *      ▲                 │ ├──wait──▶ going, but not before `later`: Drive didn't answer
 *      └────finish───────┘ └──stop──▶ stopped ──begin──▶ going, with the IDs of the try before
 *
 * - going: the app goes on by itself. Only the tab that holds the Web Lock of the work does, for the same account.
 * - stopped: by the user, or by a problem that only the user can solve. Nothing goes on by itself. The record only makes
 *   sure that the user's next try finds what this one created.
 *
 * Every try has its own `at`, later than the one before. What a try that was replaced, finished or reset still wants to
 * change means nothing any more, so a late answer can't undo a stop, or replace or remove the record of newer work.
 *
 * What the browser can't store or read isn't a state here, because then it isn't known. See `workStore.ts`.
 */

interface Common {
  /** The permission ID. No other account ever goes on with it. */
  account: string
  /** What it is about. A second try for the same thing goes on with this record. */
  of: string
  /** Whether the app goes on with it by itself. */
  going: boolean
  /** When it was last asked for. It tells the tries apart. */
  at: number
  /** Drive didn't answer. How often in a row, and when any tab may try again. */
  later?: { tries: number; at: number }
  /** Where its video file is kept. New for each file that the user chose, so that an earlier one is never taken for it. */
  kept?: string
}
/** A Local Breakdown on its way to Drive. */
export interface SaveWork extends Common {
  kind: 'save'
  title: string
  destination: Destination
  /** The file that the user had open, to notice another one. None if the Breakdown has no local Video. */
  file?: { name: string; size: number; lastModified: number }
  /** Its Video in Drive, once it is there. */
  video?: DriveReference & { hash: string }
  document?: Claim
  /** Its title when the document was last sent, which named the file. */
  sentTitle?: string
}
/** A copy of a Drive Breakdown. It holds none of the content, which can be someone else's. */
export interface CopyWork extends Common {
  kind: 'copy'
  source: DriveReference
  choice: VideoChoice
  /** The Video of the source, with the key that opened it. */
  linked?: DriveReference
  /** Checksum of the source and the choice, as the user saw them. */
  agreed: string
  /** The same for what the claims are for. */
  revision?: string
  /** New Breakdown and Segment IDs, by those in the source. */
  ids: Record<string, string>
  /** The date in the copy. Every try has the same one. Records from before #121 have it in `at`. */
  made?: number
  video?: Claim
  document?: Claim
}
/** A video file for a Drive Breakdown. */
export interface VideoWork extends Common {
  kind: 'video'
  document: DriveReference
  title: string
  fileName: string
  /** The Video that it replaces. */
  previous?: string
}
/** A move that also has to keep, or take back, people's access. It is never repeated, only told if it was cut off. */
export interface MoveWork extends Common {
  kind: 'move'
  name: string
  /** Every move has a record of its own, so that the next one can't replace a warning that nobody saw. Those from before #121 have none. */
  move?: string
}
export type Work = SaveWork | CopyWork | VideoWork | MoveWork
/** What tells one piece of work from another. */
export type WorkId = Pick<Work, 'account' | 'kind' | 'of'> & { move?: string }

export type WorkEvent =
  /** The user asks for it. `after`: a time that an earlier try had, if more is known than its record. */
  | { type: 'begin'; work: Work; after?: number }
  /** Something was found out or is about to be sent. `work` is all that this try knows. */
  | { type: 'progress'; work: Work }
  | { type: 'wait'; at: number; until: number }
  | { type: 'stop'; at: number }
  /** Nothing at all is left to do. */
  | { type: 'finish'; at: number }

/** What a new try takes over, so that it finds what the one before it created. A Video is found by its content instead. */
function foundBy(earlier: Work): Partial<SaveWork> | Partial<CopyWork> {
  switch (earlier.kind) {
    case 'save': return { document: earlier.document, sentTitle: earlier.sentTitle }
    case 'copy': return { ids: earlier.ids, made: earlier.made ?? earlier.at, revision: earlier.revision, document: earlier.document, video: earlier.video }
    default: return {}
  }
}

/** The record after `event`, or nothing if none is needed. An event of a try that is over leaves the record as it is. */
export function next(stored: Work | undefined, event: WorkEvent): Work | undefined {
  if (event.type === 'begin') {
    return {
      ...event.work, ...stored && foundBy(stored), going: true, later: undefined,
      at: Math.max(event.work.at, (stored?.at ?? 0) + 1, (event.after ?? 0) + 1),
    } as Work
  }
  if (!stored || !isCurrent(stored, event)) return stored
  switch (event.type) {
    // Whether it goes on isn't for the try to say: the user can have stopped it meanwhile.
    case 'progress': return { ...event.work, going: stored.going, later: stored.later }
    case 'wait': return { ...stored, later: { tries: (stored.later?.tries ?? 0) + 1, at: event.until } }
    case 'stop': return { ...stored, going: false, later: undefined }
    case 'finish': return undefined
  }
}
const isCurrent = (stored: Work, event: Exclude<WorkEvent, { type: 'begin' }>) => stored.at === ('work' in event ? event.work.at : event.at)
