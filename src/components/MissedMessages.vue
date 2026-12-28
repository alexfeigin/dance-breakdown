<script setup lang="ts">
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faBell, faBroom, faXmark } from '@fortawesome/free-solid-svg-icons'
import DropMenu from './DropMenu.vue'
import { clearMissed, dismiss, missed } from '../composables/messages'

/** The drawer. Always in the same place, and it never opens or announces anything by itself. */
</script>

<template>
  <DropMenu align="right" compact quiet :title="missed.length ? `Missed messages: ${missed.length}` : 'Missed messages'">
    <template #label><FontAwesomeIcon :icon="faBell" /><span v-if="missed.length" class="count" aria-hidden="true">{{ missed.length }}</span></template>
    <div class="menu-label">Missed messages</div>
    <p v-if="!missed.length" class="menu-note">Problems that left the screen before you did anything with them are listed here.</p>
    <template v-else>
      <ul>
        <li v-for="message in missed" :key="message.id">
          <span>{{ message.text }}</span>
          <!-- The menu closes after a choice. This isn't one. -->
          <button type="button" class="icon-only" :aria-label="'Remove: ' + message.text" @click.stop="dismiss(message)"><FontAwesomeIcon :icon="faXmark" /></button>
        </li>
      </ul>
      <div class="menu-divider" />
      <button type="button" @click="clearMissed"><FontAwesomeIcon :icon="faBroom" fixed-width /> Clear all</button>
    </template>
  </DropMenu>
</template>

<style scoped>
.menu { font-size: 14px; }
.count { font-size: 12px; font-weight: 600; }
ul { list-style: none; margin: 0; padding: 4px 4px 4px 10px; display: grid; gap: 4px; width: min(340px, calc(100vw - 40px)); }
li { display: flex; align-items: flex-start; gap: 6px; line-height: 1.4; }
li span { flex: 1; min-width: 0; padding-block: 5px; overflow-wrap: anywhere; }
li button.icon-only.icon-only { flex: none; justify-content: center; width: 32px; height: 32px; padding: 0; }
</style>
