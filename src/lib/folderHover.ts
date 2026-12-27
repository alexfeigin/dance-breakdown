/** How long a tile is held over a folder before that opens. A starting value, to tune after use. The cue in `styles.css` lasts as long. */
export const openDelay = 1000
/** The pointer has moved on purpose, and isn't only trembling. */
const nudge = 8

interface Point { x: number; y: number }
export interface Place<P> { key: string; path: P }

/**
 * Which folder a dragged tile is over, when that opens, and where a drop goes. Without the page, so that a test
 * can drive it. `open` resolves once the folder is on screen.
 */
export function folderHover<P>(open: (path: P) => Promise<unknown> | void) {
  let over: Place<P> | undefined
  let last: Point | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  /** Where the pointer was when a folder opened. Until it moves away from there, whatever appeared under it doesn't count. */
  let resting: Point | undefined
  /** A folder that is still loading. `at`: where the pointer was when that began, until it moves away. The old tiles are on screen meanwhile. */
  let opening: { path: P; at?: Point } | undefined
  const near = (point: Point, at: Point) => Math.hypot(point.x - at.x, point.y - at.y) < nudge

  function leave() {
    clearTimeout(timer)
    timer = undefined
    over = undefined
  }
  async function openNow(path: P) {
    leave()
    const mine = opening = { path, at: last }
    try {
      await open(path)
    } catch {
      // The library says what went wrong. The folder on screen is still the old one.
    }
    if (opening !== mine) return
    opening = undefined
    // The tiles that were under the pointer are gone.
    leave()
    resting = last
  }
  return {
    /** The pointer is here, over this folder or none. Also call it when the page scrolled under the pointer. Returns the folder that counts. */
    move(point: Point, place?: Place<P>): Place<P> | undefined {
      const moved = !last || last.x !== point.x || last.y !== point.y
      last = point
      if (opening) {
        if (opening.at && near(point, opening.at)) return
        opening.at = undefined
        // It takes a drop, but nothing else opens before this one did.
        return over = place
      }
      if (resting) {
        if (near(point, resting)) return
        resting = undefined
      }
      if (place?.key !== over?.key) {
        leave()
        over = place
      }
      // A folder that scrolled under a resting pointer takes a drop, but doesn't open.
      if (over && moved && !timer) timer = setTimeout(openNow, openDelay, over.path)
      return over
    },
    /** Ends the drag. `into` is the folder that the item was dropped on, else the one that is loading, or nothing for the one on screen. Not `settled`: a folder opened, and the pointer hasn't moved since. */
    drop(): { into?: P; settled: boolean } {
      const result = { into: over?.path ?? opening?.path, settled: !opening?.at && !resting }
      this.stop()
      return result
    },
    stop() {
      leave()
      opening = resting = last = undefined
    },
  }
}
