<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faRotateLeft, faXmark } from '@fortawesome/free-solid-svg-icons'
import { dismissUndo, holdUndo, releaseUndo, undoOffer, undoNow } from '../composables/undo'

const box = ref<HTMLElement>()
/** Where the focus was before it came here, to give it back. */
let before: Element | null = null
function entered(event: FocusEvent) {
  if (!box.value?.contains(event.relatedTarget as Node | null)) before = event.relatedTarget as Element | null
  holdUndo('focus')
}
function left(event: FocusEvent) {
  if (!box.value?.contains(event.relatedTarget as Node | null)) releaseUndo('focus')
}
watch(undoOffer, async (offer, previous) => {
  // The element is gone, and says nothing more about the pointer or the focus.
  if (!offer) ['pointer', 'focus'].forEach(releaseUndo)
  if (offer?.id === previous?.id || !box.value?.contains(document.activeElement)) return
  await nextTick()
  if (document.activeElement === document.body && before instanceof HTMLElement && before.isConnected) before.focus()
})

/** The message is far from the tile that was deleted, so the usual keys work too. A text field and a dialog keep theirs. */
function onKeydown(event: KeyboardEvent) {
  if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || !undoOffer.value) return
  if ((event.target as Element).closest?.('input, textarea, select, dialog, [contenteditable]')) return
  event.preventDefault()
  void undoNow()
}
onMounted(() => document.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="undo no-print" :class="{ shown: undoOffer }">
    <!-- Always in the page, so that screen readers announce what appears in it. -->
    <span class="visually-hidden" role="status">{{ undoOffer?.message }}</span>
    <div v-if="undoOffer" ref="box" class="undo-message" @pointerenter="holdUndo('pointer')" @pointerleave="releaseUndo('pointer')"
      @focusin="entered" @focusout="left">
      <span aria-hidden="true">{{ undoOffer.message }}</span>
      <button type="button" class="quiet" :aria-disabled="undoOffer.undoing" @click="undoNow">
        <FontAwesomeIcon :icon="faRotateLeft" :spin="undoOffer.undoing" /> Undo
      </button>
      <button type="button" class="quiet icon-only" aria-label="Dismiss" @click="dismissUndo"><FontAwesomeIcon :icon="faXmark" /></button>
    </div>
  </div>
</template>

<style scoped>
.undo-message {
  position: fixed; z-index: 36; left: 50%; bottom: calc(16px + env(safe-area-inset-bottom)); transform: translateX(-50%);
  display: flex; align-items: center; gap: 4px; width: max-content; max-width: min(560px, calc(100vw - 28px)); padding: 6px 6px 6px 16px;
  background: var(--paper); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow);
  font-size: 14px; line-height: 1.4;
}
.undo-message > span { min-width: 0; overflow-wrap: anywhere; }
@media print {
  .no-print { display: none; }
}
</style>
