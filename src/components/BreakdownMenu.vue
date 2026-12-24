<script setup lang="ts">
import { computed } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import {
  faCloudArrowUp, faCopy, faDownload, faEllipsis, faEye, faFolderTree, faPen, faPrint, faShareNodes, faTrashCan,
} from '@fortawesome/free-solid-svg-icons'
import { breakdownActions, type BreakdownAction, type Place } from '../lib/breakdownActions'
import DropMenu from './DropMenu.vue'

const props = defineProps<{
  place: Place
  name: string
  busy?: boolean
  /** Why nothing can be chosen, while `busy`. */
  note?: string
  /** Actions this user has no right to. */
  hidden?: readonly BreakdownAction[]
  /** Actions that can't be used right now, each with the reason to show. */
  unavailable?: Partial<Record<BreakdownAction, string>>
}>()
const emit = defineEmits<{ choose: [action: BreakdownAction] }>()
const items = computed(() => breakdownActions(props.place).filter(({ action }) => !props.hidden?.includes(action)))
const icons = {
  open: faPen, view: faEye, print: faPrint, duplicate: faCopy, export: faDownload,
  save: faCloudArrowUp, share: faShareNodes, move: faFolderTree, delete: faTrashCan,
}
</script>

<template>
  <DropMenu compact quiet :title="'Actions for ' + name">
    <template #label><FontAwesomeIcon :icon="faEllipsis" /></template>
    <p v-if="note" class="note">{{ note }}</p>
    <template v-for="{ action, label } in items" :key="action">
      <div v-if="action === 'delete'" class="menu-divider" />
      <button type="button" :class="{ danger: action === 'delete' }" :disabled="busy || !!unavailable?.[action]" @click="emit('choose', action)">
        <FontAwesomeIcon :icon="icons[action]" fixed-width />
        <span>{{ label }}<small v-if="unavailable?.[action]">{{ unavailable[action] }}</small></span>
      </button>
    </template>
  </DropMenu>
</template>

<style scoped>
.note { margin: 6px 10px 4px; font-size: 12px; color: var(--muted); }
small { display: block; font-weight: 400; color: var(--muted); }
</style>
