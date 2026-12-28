import { computed, onBeforeUnmount, ref, shallowRef, watch, type ShallowRef } from 'vue'
import { folderHover, type Place } from '../lib/folderHover'
import { tell } from './messages'
import { useEventListener } from '@vueuse/core'

/*
 * Dragging a tile of a library onto a folder, through folders and out again, with a mouse, a pen or a finger.
 *
 * Not the browser's own drag and drop: it sends no `dragend` once the dragged tile has left the page, which happens
 * whenever a folder opens. Touch events go on for a tile that is gone, and a mouse is followed through the library.
 *
 * In the page, `data-drag` marks a tile that can be dragged and `data-place` a folder to drop on. The library says
 * what they stand for right now, so either can turn out to be nothing. The bin is in `DragPreview.vue`.
 */

/** How long a finger rests on a tile to pick it up. Shorter than the browsers' own long press. */
const pressDelay = 400
/** How far a mouse goes before it drags, and how far a finger may tremble during the press. */
const mouseSlop = 5
const touchSlop = 10
/** The page scrolls when the pointer is this close to the top or bottom. The app's bar covers some of the top, and the bin stays above the bottom one. */
const edge = { top: 110, bottom: 70 }
const fastest = 14

interface Point { x: number; y: number }
interface Dragged<Item> { name: string; item: Item }

export function useTileDrag<Item, Path>(root: Readonly<ShallowRef<HTMLElement | null>>, preview: Readonly<ShallowRef<{ bin: HTMLElement | null } | null>>, library: {
  /** The item of a tile, unless it can't be dragged now. */
  item(id: string): Dragged<Item> | undefined
  /** A folder that this item can go into, or nothing. */
  place(key: string, item: Item): Place<Path> | undefined
  open(path: Path): Promise<unknown> | void
  /** `into` is missing if it was dropped in the folder on screen. */
  drop(item: Item, into?: Path): void
  /** Whether the user can delete it right now. Only then is there a bin. */
  deletable(item: Item): boolean
  /** Dropped on the bin. Show the folder again that the drag started in, and delete the item. */
  remove(item: Item): void
  /** Nothing moves. Show the folder again that the drag started in. */
  cancel(item: Item): void
}) {
  const dragged = shallowRef<Dragged<Item>>()
  const point = shallowRef<Point>({ x: 0, y: 0 })
  const hover = folderHover<Path>(async path => {
    try {
      await library.open(path)
    } finally {
      // The page can use the same element for a folder of the one that just opened.
      mark()
    }
  })
  const bin = computed(() => !!dragged.value && library.deletable(dragged.value.item))
  /** A drop now would delete. */
  const overBin = ref(false)
  /** The bin can appear under the pointer. It counts once the pointer has been outside it, so that letting go right there deletes nothing. */
  let binReady = false
  let binAppearedAt: Point = { x: 0, y: 0 }
  watch(bin, () => {
    binReady = overBin.value = false
    binAppearedAt = point.value
  }, { flush: 'sync' })
  /** From pressing a tile until the button or finger is up, also after the drag was cancelled. */
  let press: { id: string; start: Point; release: AbortController } | undefined
  let frame = 0

  /* ---------- the drag, however it is made ---------- */
  function under({ x, y }: Point) {
    const element = document.elementFromPoint(x, y)
    return element && root.value?.contains(element) ? element : undefined
  }
  let marked: HTMLElement | undefined
  function mark(element?: HTMLElement) {
    if (element === marked) return
    marked?.removeAttribute('data-over')
    marked = element
    marked?.setAttribute('data-over', '')
  }
  function follow(at: Point) {
    if (!dragged.value) return
    point.value = at
    overBin.value = onBin(at)
    const element = under(at)?.closest<HTMLElement>('[data-place]')
    const place = element ? library.place(element.dataset.place!, dragged.value.item) : undefined
    mark(hover.move(at, place) && element ? element : undefined)
  }
  function onBin(at: Point) {
    const box = bin.value && preview.value?.bin?.getBoundingClientRect()
    if (!box) return false
    const inside = ({ x, y }: Point) => x >= box.left && x <= box.right && y >= box.top && y <= box.bottom
    binReady ||= !inside(at) || !inside(binAppearedAt)
    return binReady && inside(at)
  }
  function pickUp(at: Point) {
    const found = press && library.item(press.id)
    if (!found || !root.value) return end()
    // Opening a shorter folder must not pull the library away from under the pointer.
    root.value.style.minHeight = root.value.offsetHeight + 'px'
    point.value = at
    dragged.value = found
    document.documentElement.classList.add('dragging-tile')
    window.getSelection()?.removeAllRanges()
    follow(at)
    frame = requestAnimationFrame(scroll)
  }
  function scroll() {
    if (!dragged.value) return
    const { y } = point.value
    const near = y < edge.top ? (y - edge.top) / edge.top : Math.max(0, y - (window.innerHeight - edge.bottom)) / edge.bottom
    if (near) {
      const before = window.scrollY
      window.scrollBy(0, Math.max(-1, Math.min(1, near)) * fastest)
      if (window.scrollY !== before) follow(point.value)
    }
    frame = requestAnimationFrame(scroll)
  }
  function finish() {
    cancelAnimationFrame(frame)
    mark()
    hover.stop()
    dragged.value = undefined
    if (root.value) root.value.style.minHeight = ''
    document.documentElement.classList.remove('dragging-tile')
  }
  function drop(at: Point) {
    const item = dragged.value?.item
    if (item === undefined) return
    follow(at)
    const { into, settled } = hover.drop()
    const binned = overBin.value
    // A folder that just opened takes the drop wherever the pointer is.
    const inside = !settled || !!under(at)
    finish()
    if (binned) return library.remove(item)
    if (inside) return library.drop(item, into)
    library.cancel(item)
    tell('Nothing was moved.')
  }
  /** Nothing moves, such as when the item is gone. */
  function cancel() {
    const item = dragged.value?.item
    if (item === undefined) return
    finish()
    library.cancel(item)
    tell('Nothing was moved.')
  }

  /* ---------- a press on a tile ---------- */
  /** The tile that a press on this element would drag. Its menu and its other buttons keep their own press. */
  function pressed(target: EventTarget | null, start: Point) {
    const element = target as Element
    if (press || element.closest('.menu, button:not(.file)')) return
    const id = element.closest<HTMLElement>('[data-drag]')?.dataset.drag
    if (id === undefined || !library.item(id)) return
    const release = new AbortController()
    press = { id, start, release }
    const { signal } = release
    // Before anything else that Escape closes.
    window.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !dragged.value) return
      event.preventDefault()
      event.stopImmediatePropagation()
      cancel()
    }, { capture: true, signal })
    return signal
  }
  function end() {
    press?.release.abort()
    press = undefined
  }
  const far = ({ x, y }: Point, slop: number) => !!press && Math.hypot(x - press.start.x, y - press.start.y) > slop

  /** The click that a browser sends after a drag must not open anything. The next press ends the wait for it. */
  function ignoreClick() {
    const done = new AbortController()
    const options = { capture: true, signal: done.signal }
    window.addEventListener('click', event => {
      done.abort()
      if (!event.detail) return
      event.preventDefault()
      event.stopImmediatePropagation()
    }, options)
    window.addEventListener('pointerdown', () => done.abort(), options)
  }

  function onPointerDown(event: PointerEvent) {
    if (event.pointerType === 'touch' || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    const signal = pressed(event.target, { x: event.clientX, y: event.clientY })
    if (!signal) return
    let dragging = false
    const mine = (action: (event: PointerEvent) => void) => (other: PointerEvent) => { if (other.pointerId === event.pointerId) action(other) }
    window.addEventListener('pointermove', mine(move => {
      const at = { x: move.clientX, y: move.clientY }
      // The button came up where the page couldn't hear it.
      if (!move.buttons) {
        cancel()
        end()
      } else if (dragging) follow(at)
      else if (far(at, mouseSlop)) {
        dragging = true
        // The library stays when the tile goes, and hears the pointer over disabled buttons too.
        root.value?.setPointerCapture(event.pointerId)
        pickUp(at)
      }
    }), { signal })
    window.addEventListener('pointerup', mine(up => {
      if (dragging) ignoreClick()
      drop({ x: up.clientX, y: up.clientY })
      end()
    }), { signal })
    window.addEventListener('pointercancel', mine(() => {
      cancel()
      end()
    }), { signal })
  }

  function onTouchStart(event: TouchEvent) {
    const [touch] = event.changedTouches
    const at = ({ clientX: x, clientY: y }: Touch) => ({ x, y })
    if (event.touches.length > 1) {
      // Two fingers zoom. A drag that is under way goes on with the first.
      if (!dragged.value) end()
      return
    }
    // An earlier press never ended, such as after the browser took it over.
    if (!dragged.value) end()
    const signal = pressed(event.target, at(touch))
    if (!signal) return
    let dragging = false
    const timer = setTimeout(() => {
      dragging = true
      pickUp(at(touch))
    }, pressDelay)
    signal.addEventListener('abort', () => clearTimeout(timer))
    const mine = (action: (touch: Touch, event: TouchEvent) => void) => (other: Event) => {
      const found = [...(other as TouchEvent).changedTouches].find(({ identifier }) => identifier === touch.identifier)
      if (found) action(found, other as TouchEvent)
    }
    // On the element itself: it gets these events even after it left the page, and nothing around it does.
    const element = event.target!
    element.addEventListener('touchmove', mine((touch, move) => {
      if (dragging) {
        if (move.cancelable) move.preventDefault()
        follow(at(touch))
      } else if (far(at(touch), touchSlop)) end()
    }), { signal, passive: false })
    element.addEventListener('touchend', mine((touch, up) => {
      if (dragging) {
        // No click follows.
        if (up.cancelable) up.preventDefault()
        drop(at(touch))
      }
      end()
    }), { signal, passive: false })
    element.addEventListener('touchcancel', mine(() => {
      cancel()
      end()
    }), { signal })
    // The browser's own menu for a link.
    window.addEventListener('contextmenu', menu => menu.preventDefault(), { capture: true, signal })
  }
  /** Links and pictures can be dragged by the browser itself. */
  function onDragStart(event: DragEvent) {
    if (press) event.preventDefault()
  }

  useEventListener(root, 'pointerdown', onPointerDown)
  useEventListener(root, 'touchstart', onTouchStart, { passive: true })
  // Safari lets a touch be kept from scrolling only if something listened before it began.
  useEventListener(root, 'touchmove', () => {}, { passive: false })
  useEventListener(root, 'dragstart', onDragStart)
  onBeforeUnmount(() => {
    cancel()
    end()
  })
  return { dragged, point, bin, overBin, cancel }
}
