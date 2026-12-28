<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faChevronDown } from '@fortawesome/free-solid-svg-icons'
import { useEventListener } from '@vueuse/core'

withDefaults(defineProps<{ align?: 'left' | 'right'; label?: string; title?: string; compact?: boolean; quiet?: boolean }>(), {
  align: 'right',
})

const root = useTemplateRef('root')
const summary = useTemplateRef('summary')
const panel = useTemplateRef('panel')
const open = ref(false)

/* ---------- keep the open panel inside the viewport (phones) ---------- */
const EDGE = 8
const shiftX = ref(0)
const maxHeight = ref<number | null>(null)
const above = ref(false)

function viewport() {
  const vv = window.visualViewport
  return {
    width: vv?.width ?? document.documentElement.clientWidth,
    height: vv?.height ?? window.innerHeight,
  }
}

/** Nudge the panel sideways and limit its height so it stays on screen. */
function place() {
  const el = panel.value
  if (!open.value || !el || !summary.value) return
  const { width, height } = viewport()

  // Horizontal: measure where the panel sits without our shift, then clamp.
  const rect = el.getBoundingClientRect()
  const naturalLeft = rect.left - shiftX.value
  const naturalRight = naturalLeft + rect.width
  let shift = 0
  if (naturalRight > width - EDGE) shift = width - EDGE - naturalRight
  if (naturalLeft + shift < EDGE) shift = EDGE - naturalLeft
  shiftX.value = shift

  // Vertical: open downward unless there is much more room above.
  const anchor = summary.value.getBoundingClientRect()
  const below = height - anchor.bottom - EDGE - 6
  const room = anchor.top - EDGE - 6
  above.value = below < Math.min(el.scrollHeight, 240) && room > below
  const cssCap = Math.min(520, height * 0.7) // matches the stylesheet's max-height
  maxHeight.value = Math.max(120, Math.floor(Math.min(cssCap, above.value ? room : below)))
}

let observer: ResizeObserver | null = null
watch(open, async (isOpen) => {
  observer?.disconnect()
  shiftX.value = 0
  maxHeight.value = null
  above.value = false
  if (!isOpen) return
  await nextTick()
  place()
  // Menu content can change size while open (e.g. library search results).
  if (panel.value && 'ResizeObserver' in window) {
    observer = new ResizeObserver(() => place())
    observer.observe(panel.value)
  }
})
function onViewportChange() {
  if (open.value) place()
}

function close() {
  if (root.value) root.value.open = false
}
defineExpose({ close })

function onDocumentClick(event: MouseEvent) {
  if (root.value?.open && !root.value.contains(event.target as Node)) close()
}
function onKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && root.value?.open) {
    close()
    summary.value?.focus()
  }
}
/* ---------- arrow keys: Down and Up open the menu and go through what can be chosen, Home and End to its ends ---------- */
/** The slot decides what is in the menu, so this looks. */
// eslint-disable-next-line no-restricted-properties -- a template ref can't reach into a slot
const choices = () => [...panel.value!.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled)')]
/** Home and End move the caret there. */
const isTextField = (element: EventTarget | null) => element instanceof HTMLInputElement && !['file', 'checkbox', 'radio'].includes(element.type)

async function onArrow(event: KeyboardEvent) {
  const { key, target } = event
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return
  // `open` follows a moment after the element, so a quick key after Escape would find it out of date.
  const opening = !root.value!.open
  if (!(key === 'ArrowDown' || key === 'ArrowUp' || ((key === 'Home' || key === 'End') && !opening && !isTextField(target)))) return
  event.preventDefault()
  // Cut mode has its own use for keys.
  event.stopPropagation()
  if (opening) root.value!.open = true
  if (!open.value) {
    open.value = true
    await nextTick()
    // A field in the menu can have taken the focus.
    if (panel.value?.contains(document.activeElement)) return
  }
  const all = choices()
  const at = all.indexOf(document.activeElement as HTMLElement)
  const to = key === 'Home' ? 0 : key === 'End' ? -1 : key === 'ArrowDown' ? (at + 1) % all.length : Math.max(at, 0) - 1
  all.at(to)?.focus()
}
// Read before the button's own handler runs: an action that makes the page busy disables it at once.
let enabled = false
function beforeChoice(event: MouseEvent) {
  enabled = !(event.target as HTMLElement).closest('button')?.disabled
}
/** Close after any enabled menu button is chosen. */
function onPanelClick(event: MouseEvent) {
  const button = (event.target as HTMLElement).closest('button')
  if (!button || !enabled) return
  // The chosen button disappears. Without this, keyboard users would start over at the top of the page.
  // A mouse or touch (detail > 0) leaves focus where the browser puts it.
  if (event.detail === 0) summary.value?.focus({ preventScroll: true })
  close()
}
// Not @click.capture: Vue can skip a button's handler when an earlier Vue handler saw the same event.
useEventListener(root, 'click', beforeChoice, true)
useEventListener(document, 'click', onDocumentClick)
useEventListener(document, 'keydown', onKeydown)
useEventListener(window, 'resize', onViewportChange)
useEventListener(() => window.visualViewport, 'resize', onViewportChange)
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <details ref="root" class="menu" :class="{ 'icon-menu': compact, quiet }" @toggle="open = !!root?.open" @keydown="onArrow">
    <summary ref="summary" :title="title" :aria-label="title">
      <slot name="label">{{ label }} <FontAwesomeIcon :icon="faChevronDown" class="caret" /></slot>
    </summary>
    <div
      ref="panel"
      class="menu-panel"
      :class="[align, { above }]"
      :style="{
        transform: shiftX ? `translateX(${shiftX}px)` : undefined,
        maxHeight: maxHeight ? `${maxHeight}px` : undefined,
      }"
      @click="onPanelClick"
    >
      <slot v-if="open" :close="close" />
    </div>
  </details>
</template>

<style scoped>
.menu { position: relative; flex-shrink: 0; }
summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  font-weight: 600;
  font-size: 14px;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 12px;
  user-select: none;
  white-space: nowrap;
}
summary::-webkit-details-marker { display: none; }
.caret { font-size: 10px; }
summary:hover, .menu[open] summary { border-color: var(--focus); }
summary:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.icon-menu summary { font-size: 17px; padding: 3px 10px; height: 34px; line-height: 1; min-width: 34px; }
.quiet summary { border: 0; color: var(--muted); background: transparent; }
.quiet summary:hover, .quiet[open] summary { background: var(--accent-soft); }
.menu-panel {
  position: absolute;
  top: calc(100% + 6px);
  /* Above the messages: the user has just opened it. */
  z-index: 61;
  background: var(--paper);
  border: 1px solid var(--line);
  box-shadow: var(--shadow);
  border-radius: 10px;
  padding: 5px;
  width: max-content;
  min-width: 220px;
  max-width: calc(100vw - 16px);
  max-height: min(70vh, 520px);
  overflow-y: auto;
}
.menu-panel.above { top: auto; bottom: calc(100% + 6px); }
.menu-panel.right { right: 0; }
.menu-panel.left { left: 0; }
.menu-panel :deep(button), .menu-panel :deep(label.btn) {
  display: flex;
  justify-content: flex-start;
  width: 100%;
  border: 0;
  text-align: left;
  font-size: 14px;
  padding: 8px 10px;
  white-space: normal;
  border-radius: 6px;
  font-weight: 500;
  gap: 9px;
  background: transparent;
}
/* Labels wrap, icons keep their size. */
.menu-panel :deep(svg) { flex: none; }
.menu-panel :deep(button:hover:not(:disabled)), .menu-panel :deep(label.btn:hover) { background: var(--hover); }
.menu-panel :deep(button.danger) { color: var(--danger); }
.menu-panel :deep(.menu-label) {
  color: var(--muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  padding: 8px 10px 3px;
  font-weight: 650;
}
.menu-panel :deep(.menu-note) { margin: 6px 10px 4px; max-width: 250px; font-size: 12px; color: var(--muted); }
.menu-panel :deep(.menu-divider) { border-top: 1px solid var(--line); margin: 3px 4px; }
.menu-panel :deep(a.menu-link) {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 14px;
  text-decoration: none;
}
.menu-panel :deep(a.menu-link:hover) { background: var(--hover); }
@media (max-width: 600px) {
  summary { padding: 7px 10px; font-size: 13px; }
  .icon-menu summary { padding: 3px 9px; font-size: 17px; }
  .menu-panel { min-width: min(200px, calc(100vw - 16px)); }
}
</style>
