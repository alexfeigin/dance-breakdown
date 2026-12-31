import { isNamed, slugify, uniqueSlug } from '../breakdown/slug'
import type { Breakdown, Move } from '../breakdown/types'

/** The object store `kv` with these on this browser, in this order. Without `library`, the Move Library gets its first-run contents. */
export function asRecords({ breakdowns = [], library }: { breakdowns?: Breakdown[]; library?: Move[] }): Record<string, unknown> {
  const taken: string[] = []
  const record = <T extends { id: string }>(prefix: string, value: T, position: number) =>
    [prefix + value.id, { version: 1, revision: 'first ' + value.id, history: [], position, value }] as const
  return Object.fromEntries([
    ['records', { version: 2, seeded: !!library }],
    ...breakdowns.map((breakdown, i) => {
      const slug = breakdown.slug ?? (isNamed(breakdown.title) ? uniqueSlug(slugify(breakdown.title), taken) : null)
      if (slug) taken.push(slug)
      return record('breakdown:', { ...breakdown, slug }, i)
    }),
    ...(library ?? []).map((move, i) => record('move:', move, i)),
  ])
}
