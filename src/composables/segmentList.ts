import { ref } from 'vue'
import type { Segment } from '../lib/breakdown/types'
import { makeSegment } from '../lib/breakdown/seed'
import { tell } from './messages'

/**
 * Adds, moves and removes Segments of the Breakdown on screen, and says so. A Segment stays the same object throughout.
 * `show` brings one into view once it is on the page, and with `naming` ready to type its name.
 */
export function useSegmentList(segments: () => Segment[], show: (segment: Segment, naming?: boolean) => void) {
  const removed = ref<{ segment: Segment; index: number; prevId?: string; nextId?: string } | null>(null)

  function add(segment: Segment = makeSegment(), index = segments().length) {
    segments().splice(index, 0, segment)
    show(segment, true)
    tell('Segment added')
  }
  function move(segment: Segment, delta: number) {
    const list = segments()
    const from = list.indexOf(segment)
    const to = from + delta
    if (from < 0 || to < 0 || to >= list.length) return
    list.splice(from, 1)
    list.splice(to, 0, segment)
    show(segment)
    tell('Order updated')
  }
  function remove(segment: Segment) {
    const list = segments()
    const index = list.indexOf(segment)
    if (index < 0) return
    removed.value = { segment, index, prevId: list[index - 1]?.id, nextId: list[index + 1]?.id }
    list.splice(index, 1)
    tell('Segment removed')
  }
  /** Back between its neighbours, as far as they are still there. */
  function undoRemove() {
    if (!removed.value) return
    const list = segments()
    const { segment, index, prevId, nextId } = removed.value
    const nextIndex = list.findIndex(p => p.id === nextId)
    const prevIndex = list.findIndex(p => p.id === prevId)
    const target = nextIndex >= 0 ? nextIndex : prevIndex >= 0 ? prevIndex + 1 : Math.min(index, list.length)
    list.splice(target, 0, segment)
    removed.value = null
    show(segment)
    tell('Segment restored')
  }
  return { add, move, remove, removed, undoRemove }
}
