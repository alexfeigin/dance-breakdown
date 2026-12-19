<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

withDefaults(defineProps<{ align?: 'left' | 'right'; label?: string; title?: string; compact?: boolean }>(), {
  align: 'right',
})

const root = ref<HTMLDetailsElement>()
const open = ref(false)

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
    root.value.querySelector('summary')?.focus()
  }
}
/** Close after any enabled menu button is chosen. */
function onPanelClick(event: MouseEvent) {
  const button = (event.target as HTMLElement).closest('button')
  if (button && !button.disabled && !button.dataset.keepOpen) close()
}
onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('click', onDocumentClick)
  document.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <details ref="root" class="menu" :class="{ 'icon-menu': compact }" @toggle="open = !!root?.open">
    <summary :title="title" :aria-label="title">
      <slot name="label">{{ label }} <span aria-hidden="true">▾</span></slot>
    </summary>
    <div class="menu-panel" :class="align" @click="onPanelClick">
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
summary:hover, .menu[open] summary { border-color: var(--focus); }
summary:focus-visible { outline: 3px solid var(--focus); outline-offset: 2px; }
.icon-menu summary { font-size: 21px; padding: 3px 10px; height: 34px; line-height: 1; min-width: 34px; }
.menu-panel {
  position: absolute;
  top: calc(100% + 6px);
  z-index: 30;
  background: var(--paper);
  border: 1px solid var(--line);
  box-shadow: 0 10px 30px #25312e20;
  border-radius: 10px;
  padding: 5px;
  min-width: 220px;
  max-height: min(70vh, 520px);
  overflow-y: auto;
}
.menu-panel.right { right: 0; }
.menu-panel.left { left: 0; }
.menu-panel :deep(button) {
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
  background: transparent;
}
.menu-panel :deep(button:hover:not(:disabled)) { background: var(--hover); }
.menu-panel :deep(button.danger) { color: var(--danger); }
.menu-panel :deep(.menu-label) {
  color: var(--muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  padding: 8px 10px 3px;
  font-weight: 650;
}
.menu-panel :deep(.menu-divider) { border-top: 1px solid var(--line); margin: 3px 4px; }
.menu-panel :deep(a.menu-link) {
  display: block;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 14px;
  text-decoration: none;
}
.menu-panel :deep(a.menu-link:hover) { background: var(--hover); }
@media (max-width: 600px) {
  summary { padding: 7px 10px; font-size: 13px; }
  .icon-menu summary { padding: 3px 9px; font-size: 21px; }
  .menu-panel { min-width: 200px; }
}
</style>
