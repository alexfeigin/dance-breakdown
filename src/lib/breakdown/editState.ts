/*
 * Where the edits of a Breakdown are, and what leads from one state to the next. This is the same on this browser and
 * in Google Drive. What the places do in each state is in `store.ts` and `driveSync.ts`.
 *
 *   saved ──edit──▶ edited ──send──▶ saving ──stored──▶ saved, or edited if the user typed on
 *                     ▲                 ├──fail──▶ failed ──send──▶ saving, after a while and again and again
 *                     │                 ├──refuse──▶ refused, until the user asks for another try
 *                     │                 └──compete──▶ twoVersions ──▶ saving mine, settled with the other one, or
 *                     │                                                  edited again if the other one is gone
 *                     └──recover── leftBehind ◀──find── saved
 *
 * Whether the edits outlive this tab is a separate question, because a browser can refuse to store them in any state.
 */

export type EditState =
  /** Nothing is unsaved. */
  | { at: 'saved' }
  /** Not sent yet. That is due soon, or as soon as there is a connection. */
  | { at: 'edited' }
  /** On its way. `newer`: the user typed since it was sent. `failures` and `why` are about the tries before this one. */
  | { at: 'saving'; newer: boolean; failures: number; why: string }
  /** It didn't work `failures` times in a row. The app tries again by itself. */
  | { at: 'failed'; failures: number; why: string }
  /** It can't work until something changes, such as the user's answer or their rights. */
  | { at: 'refused'; why: string }
  /** The Breakdown changed in another place too. Nothing is sent until the user chooses one of the two versions. */
  | { at: 'twoVersions' }
  /** Edits from an earlier visit were found. Nothing is sent, and they aren't on screen, until the user recovers or abandons them. */
  | { at: 'leftBehind' }

export type EditEvent =
  /** The user changed something. */
  | { type: 'edit' }
  | { type: 'send' }
  /** `behind`: what is stored now isn't all of what was sent, because an earlier try had arrived. */
  | { type: 'stored'; behind?: boolean }
  | { type: 'fail'; why: string }
  | { type: 'refuse'; why: string }
  | { type: 'compete' }
  | { type: 'find' }
  | { type: 'recover' }
  /** What was in the way is gone, or the connection that was saving is. The edits are still to be saved. */
  | { type: 'goOn' }
  /** There is nothing to save any more: undone, abandoned, given up for the other version, or stored all along. */
  | { type: 'settle' }

export const saved: EditState = { at: 'saved' }
/** Whether edits on screen aren't saved. */
export const isUnsaved = ({ at }: EditState) => at !== 'saved' && at !== 'leftBehind'

/** The state after `event`. An event that means nothing in a state leaves it as it is. */
export function next(state: EditState, event: EditEvent): EditState {
  switch (event.type) {
    case 'edit':
      if (state.at === 'saved') return { at: 'edited' }
      return state.at === 'saving' ? { ...state, newer: true } : state
    case 'send':
      if (!isUnsaved(state) || state.at === 'saving') return state
      return { at: 'saving', newer: false, ...state.at === 'failed' ? { failures: state.failures, why: state.why } : { failures: 0, why: '' } }
    case 'stored':
      if (state.at !== 'saving') return state
      return state.newer || event.behind ? { at: 'edited' } : saved
    case 'fail':
      return state.at === 'saving' ? { at: 'failed', failures: state.failures + 1, why: event.why } : state
    case 'refuse':
      return isUnsaved(state) ? { at: 'refused', why: event.why } : state
    case 'compete':
      return isUnsaved(state) && state.at !== 'twoVersions' ? { at: 'twoVersions' } : state
    case 'find':
      return state.at === 'saved' ? { at: 'leftBehind' } : state
    case 'recover':
      return state.at === 'leftBehind' ? { at: 'edited' } : state
    case 'goOn':
      return isUnsaved(state) ? { at: 'edited' } : state
    case 'settle':
      return saved
  }
}
