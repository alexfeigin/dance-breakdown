import { faRotateLeft } from '@fortawesome/free-solid-svg-icons'
import { tell } from './messages'

/** For any action: say what was done, and how to undo it. `undo` reports its own failure, because only it knows why. */
export function offerUndo({ message, undo, ...rest }: {
  message: string
  undo: () => unknown
  /** The offer is over, whether or not it was used. */
  ended?: () => void
  /** Ends the offer early, such as when the connection it needs is gone. */
  signal?: AbortSignal
}) {
  return tell(message, { ...rest, undo: true, actions: [{ label: 'Undo', icon: faRotateLeft, run: undo }] })
}
