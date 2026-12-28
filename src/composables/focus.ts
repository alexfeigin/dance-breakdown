import { nextTick } from 'vue'

/** The element that had the focus can be gone, such as a deleted tile. Then a keyboard user goes on here, not at the top of the page. */
export async function catchFocus(next: () => HTMLElement | null | undefined) {
  await nextTick()
  if (document.activeElement === document.body) next()?.focus({ preventScroll: true })
}
