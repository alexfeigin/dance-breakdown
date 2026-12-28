import { shallowRef } from 'vue'
import { isNamed, sameSlug, slugify, uniqueSlug } from '../lib/breakdown/slug'
import type { Breakdown } from '../lib/breakdown/types'
import { state } from './localState'

/* The URLs of Local Breakdowns: which one a URL stands for, and which one a Breakdown gets. */

/** Slugs a Breakdown had earlier in this session, so a URL that was just replaced still resolves. */
const formerSlugs = new Map<string, string>()

/** The key in the address bar, and the Breakdown it stands for if that was decided by what is on screen. */
let shownKey: string | undefined
const shown = shallowRef<{ key: string; id: string }>()

/** Tell the store which key the page shows. */
export function showBreakdown(key: string | undefined) {
  if (key === shownKey) return
  shownKey = key
  shown.value = undefined
}

/**
 * Another tab's change can give the URL on screen to a different Breakdown, one that
 * took the same name first. Stay with the one the user was looking at until the
 * address bar has its new URL.
 */
export function keepShown(update: () => void) {
  const open = shownKey === undefined ? undefined : findBreakdown(shownKey)
  update()
  if (open && state.breakdowns.includes(open) && findBreakdown(shownKey!) !== open) shown.value = { key: shownKey!, id: open.id }
}

/** The Breakdown a URL points at: by its slug (ignoring case), its id, or a slug it had before. */
export function findBreakdown(key: string): Breakdown | undefined {
  return (
    (shown.value?.key === key ? state.breakdowns.find(p => p.id === shown.value!.id) : undefined) ??
    state.breakdowns.find(p => p.slug && sameSlug(p.slug, key)) ??
    state.breakdowns.find(p => p.id === key) ??
    state.breakdowns.find(p => p.id === formerSlugs.get(key.toLowerCase()))
  )
}

/** Whether the page on screen is about this Breakdown. */
export const isShown = (breakdown: Breakdown) => shownKey !== undefined && findBreakdown(shownKey) === breakdown

/** Change a Breakdown's URL by hand. The caller checks `slugInUse` first. */
export function setSlug(breakdown: Breakdown, slug: string): void {
  if (breakdown.slug) formerSlugs.set(breakdown.slug.toLowerCase(), breakdown.id)
  breakdown.slug = slug
}

/** What goes in the URL for a Breakdown. */
export const routeKey = (breakdown: Breakdown): string => breakdown.slug ?? breakdown.id

/** Whether another Breakdown already uses this slug (ignoring case). */
export function slugInUse(slug: string, except?: Breakdown): boolean {
  return state.breakdowns.some(p => p !== except && p.slug != null && sameSlug(p.slug, slug))
}

/** `slug`, numbered if another Breakdown has it. */
export const freeSlug = (slug: string, breakdown: Breakdown) => uniqueSlug(slug, state.breakdowns.filter(p => p !== breakdown && p.slug).map(p => p.slug!))

/** Give a Breakdown its URL from its title, the first time it has a real name. Returns whether it got one. */
export function nameSlug(breakdown: Breakdown): boolean {
  if (breakdown.slug || !isNamed(breakdown.title)) return false
  breakdown.slug = freeSlug(slugify(breakdown.title), breakdown)
  return true
}
