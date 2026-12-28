import { timings } from './timings'

/** How long to wait before a save that failed `failures` times in a row is tried again. Longer each time, up to a minute. */
export const retryDelay = (failures: number) => Math.min(timings.saveAgain * 2 ** (failures - 1), 60_000)
