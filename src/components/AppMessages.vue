<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faCheck, faCircleExclamation, faCircleInfo, faRotateRight, faTriangleExclamation, faXmark } from '@fortawesome/free-solid-svg-icons'
import { frontDialog } from '../composables/dialogs'
import { act, dismiss, hold, messages, notice, release, undoLast, type Message } from '../composables/messages'

const icons = { error: faCircleExclamation, warning: faTriangleExclamation, info: faCircleInfo, busy: faRotateRight, done: faCheck }
const said = { error: 'Error: ', warning: 'Warning: ', info: '' }
const icon = (message: Message) => icons[message.progress ?? message.tone]
/** “Uploading Video · 45%”. Screen readers hear the words, not every number. */
function split(text: string) {
  const [, words, percent] = /^(.*?)(?: · )?(\d+)%$/.exec(text) ?? [undefined, text, undefined]
  return { words, percent }
}

const box = ref<HTMLElement>()
/** Where the focus was before it came here, to give it back. */
let before: Element | null = null
const inside = (node: EventTarget | null) => !!box.value?.contains(node as Node | null)
function entered(event: FocusEvent) {
  if (!inside(event.relatedTarget)) before = event.relatedTarget as Element | null
  hold('focus')
}
function left(event: FocusEvent) {
  if (!inside(event.relatedTarget)) release('focus')
}
// The newest is in view, unless the user is reading the others.
watch(() => messages.at(-1)?.id, async () => {
  if (box.value?.matches(':hover') || inside(document.activeElement)) return
  await nextTick()
  box.value?.scrollTo({ top: box.value.scrollHeight })
})
// An element that is gone, or that went into a dialog, doesn't report that the pointer or the focus left it.
watch([() => messages.map(({ id }) => id).join(), frontDialog], async () => {
  const focused = inside(document.activeElement)
  await nextTick()
  if (focused && document.activeElement === document.body && before instanceof HTMLElement && before.isConnected) before.focus()
  if (!inside(document.activeElement)) release('focus')
  // What slid under a resting pointer isn't being read. The next movement holds again.
  release('pointer')
})

/** Keys pressed on a message are for its buttons, not for the page, where they play the Video or cut. */
function onKeydown(event: KeyboardEvent) {
  if (!event.ctrlKey && !event.metaKey) event.stopPropagation()
}
/** A message is far from the tile that was deleted, so the usual keys work too. A text field and a dialog keep theirs. */
function onShortcut(event: KeyboardEvent) {
  if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
  if ((event.target as Element).closest?.('input, textarea, select, dialog, [contenteditable]')) return
  if (undoLast()) event.preventDefault()
}
onMounted(() => document.addEventListener('keydown', onShortcut))
onBeforeUnmount(() => document.removeEventListener('keydown', onShortcut))
</script>

<template>
  <!-- In the dialog in front, because nothing outside of it can be used. Always there, so that screen readers announce what appears in it.
       Only a pointer that moves holds the messages. One that rested where a message appeared isn't reading it.
       A click deals with a message. Scrolling the messages by touch doesn't. -->
  <Teleport :to="frontDialog ?? 'body'">
    <div ref="box" class="messages" role="status" aria-label="Messages" aria-atomic="false"
      @pointermove="hold('pointer')" @pointerleave="release('pointer')" @focusin="entered" @focusout="left" @keydown="onKeydown">
      <div v-for="message in messages" :key="message.id" class="message" :class="message.progress ? 'progress' : message.tone" @click="notice(message)">
        <FontAwesomeIcon :icon="icon(message)" :spin="message.progress === 'busy'" />
        <span class="text">
          <span class="visually-hidden">{{ said[message.tone] }}</span><span>{{ split(message.text).words }}</span>
          <span v-if="split(message.text).percent" aria-hidden="true"> · {{ split(message.text).percent }}%<progress :value="split(message.text).percent" max="100" /></span>
        </span>
        <button v-for="action in message.actions" :key="action.label" type="button" class="quiet" :aria-disabled="message.acting" @click="act(message, action)">
          <FontAwesomeIcon v-if="action.icon" :icon="action.icon" :spin="message.acting" /> {{ action.label }}
        </button>
        <button v-if="message.progress !== 'busy'" type="button" class="quiet icon-only" aria-label="Dismiss" @click="dismiss(message)"><FontAwesomeIcon :icon="faXmark" /></button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* Above everything, also the Cut screen. Only the messages take the pointer, not the space around them. */
.messages {
  position: fixed; z-index: 60; inset: auto 0 calc(2px + env(safe-area-inset-bottom)); margin-inline: auto; pointer-events: none;
  display: flex; flex-direction: column; align-items: center; gap: 8px; width: min(588px, 100vw);
  /* If they don't fit, they scroll, and leave the top of the page usable. The padding is room for their shadows. */
  max-height: 60dvh; overflow-y: auto; overscroll-behavior: contain; padding: 14px;
}
.message {
  pointer-events: auto; flex: none; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 2px 4px; max-width: 100%; padding: 6px 6px 6px 14px;
  background: var(--paper); color: var(--ink); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow);
  font-size: 14px; line-height: 1.4; text-align: left;
}
.message > svg { flex: none; margin-right: 6px; color: var(--accent); }
.text { flex: 1 1 0; min-width: min(200px, 38vw); padding-block: 5px; overflow-wrap: anywhere; }
.error { background: var(--danger-soft); border-color: var(--danger-line); }
.error > svg { color: var(--danger); }
.warning { background: var(--warning-soft); border-color: var(--warning-line); }
.warning > svg { color: var(--warning); }
progress { display: block; width: 100%; height: 5px; margin-top: 5px; accent-color: var(--accent); }
/* The bin and the tiles below are what a drag is about. */
:global(.dragging-tile .messages) { visibility: hidden; }
@media print {
  .messages { display: none; }
}
</style>
