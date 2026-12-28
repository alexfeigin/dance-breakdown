/// <reference types="vite/client" />
/*
 * How long the app waits on purpose, in ms. Every wait that a user or a test sits through belongs here, so that a test
 * whose subject isn't the wait doesn't take the real time. The browser tests set their own in `e2e/fixtures.ts`.
 */
const real = {
  /** After the last edit, before it is saved on this browser. */
  saveHere: 350,
  /** The same for a Drive Breakdown. */
  saveInDrive: 700,
  /** After a save failed, before it is tried again. Each further try waits longer: see `retryDelay`. */
  saveAgain: 2000,
  /** Between looks at whether an open Drive Breakdown changed. */
  checkDrive: 3000,
  /** How long the contents of a restored folder are left alone, because Drive still answers that they are trashed. */
  returnToListing: 3000,
  /** Without an answer from the tab that is editing, before another one takes over. Its answer can be late if it is busy. */
  silentTab: 1500,
}
export type Timings = typeof real

declare global {
  /** Set by the browser tests before the app loads. */
  var testTimings: Partial<Timings> | undefined
}

/** Only the build for the browser tests looks for other values. */
export const timings: Readonly<Timings> = import.meta.env.MODE === 'e2e' ? { ...real, ...globalThis.testTimings } : real
