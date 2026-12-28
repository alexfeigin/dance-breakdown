/**
 * URL keys for breakdowns ("slugs"): `#/breakdown/Footwork_Variations` instead of a uuid.
 * Spaces become underscores and anything that isn't a letter, digit, `_` or `-` is dropped.
 * Case is kept for readability, but two slugs that differ only in case count as the same.
 */

/** The title a new Breakdown starts with; it doesn't count as a name, so it gets no slug. */
export const DEFAULT_TITLE = 'New Breakdown'
/** With the spelling from before #24, which stored Breakdowns, drafts and Drive files still have. */
export const DEFAULT_TITLES = [DEFAULT_TITLE, 'New breakdown']

/** Clean text into a slug; '' when nothing usable is left. */
export function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // é → e
    .trim()
    .replace(/\s+/g, '_')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .replace(/_{2,}/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
}

export const sameSlug = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** `base`, or `base_2`, `base_3`… whichever is free (case-insensitive). Empty bases become "breakdown". */
export function uniqueSlug(base: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map(s => s.toLowerCase()))
  const root = base || 'breakdown'
  if (!used.has(root.toLowerCase())) return root
  for (let n = 2; ; n++) if (!used.has(`${root}_${n}`.toLowerCase())) return `${root}_${n}`
}

/** Whether a title is a real name the slug should be made from. */
export const isNamed = (title: string) => !['', ...DEFAULT_TITLES].includes(title.trim())
