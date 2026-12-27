import { shallowRef } from 'vue'

/** How long an action can be undone from its message. A starting value, to tune after use. */
const undoSeconds = 10

interface Offer {
  /** What was done. */
  message: string
  /** Rejects if it could not be undone. The action reports that itself, because only it knows why. */
  undo: () => Promise<unknown>
  /** The offer is over, whether or not it was used. */
  ended?: () => void
  /** Ends the offer early, such as when the account it belongs to is disconnected. */
  signal?: AbortSignal
}
interface Open extends Offer {
  id: number
  undoing: boolean
}

/** The one action that can be undone right now. For any action: say what was done, and how to undo it. */
export const undoOffer = shallowRef<Open>()
let opened = 0
let timer: ReturnType<typeof setTimeout> | undefined
let started = 0
let left = 0
/** The pointer or focus is on the message, or more is being found out about it. */
const holds = new Set<string>()

function close(id: number) {
  const offer = undoOffer.value
  if (offer?.id !== id) return
  clearTimeout(timer)
  timer = undefined
  undoOffer.value = undefined
  offer.ended?.()
}
function count() {
  clearTimeout(timer)
  timer = undefined
  const offer = undoOffer.value
  if (!offer || holds.size || offer.undoing) return
  started = Date.now()
  timer = setTimeout(() => close(offer.id), left)
}

/** The countdown waits until `release` is called for the same reason. */
export function holdUndo(reason: string) {
  if (timer) left -= Date.now() - started
  holds.add(reason)
  count()
}
export function releaseUndo(reason: string) {
  if (holds.delete(reason)) count()
}

export function offerUndo(offer: Offer) {
  if (offer.signal?.aborted) return offer.ended?.()
  if (undoOffer.value) close(undoOffer.value.id)
  const id = ++opened
  // The pointer or focus stays on the message when only its text changes.
  holds.delete('more')
  left = undoSeconds * 1000
  undoOffer.value = { ...offer, id, undoing: false }
  offer.signal?.addEventListener('abort', () => close(id), { once: true })
  count()
  return {
    /** Say more once it is known. The countdown waits for that. */
    follow(more: Promise<string | undefined>) {
      const reason = 'more'
      holdUndo(reason)
      void more.catch(() => undefined).then(text => {
        if (undoOffer.value?.id !== id) return
        if (text) undoOffer.value = { ...undoOffer.value, message: offer.message + ' ' + text }
        releaseUndo(reason)
      })
    },
  }
}

export function dismissUndo() {
  if (undoOffer.value) close(undoOffer.value.id)
}

export async function undoNow() {
  const offer = undoOffer.value
  if (!offer || offer.undoing) return
  undoOffer.value = { ...offer, undoing: true }
  count()
  // The action has reported a failure.
  await offer.undo().catch(() => {})
  close(offer.id)
}
