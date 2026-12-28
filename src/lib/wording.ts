/** How the app names things that have no title, and counts them. Files in Drive have names of their own: see `fileName`. */
const titled = (untitled: string) => (title?: string) => title?.trim() ? title : untitled

export const breakdownTitle = titled('Untitled Breakdown')
export const segmentTitle = titled('Untitled Segment')

/** "1 Segment", "2 Segments" */
export const count = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`
