<script setup lang="ts">
import { computed, ref, useTemplateRef } from 'vue'
import { FontAwesomeIcon } from '@fortawesome/vue-fontawesome'
import { faGear, faPlus } from '@fortawesome/free-solid-svg-icons'
import { makeSegment, segmentFromMove } from '../lib/breakdown/seed'
import { state } from '../composables/localState'
import type { Segment } from '../lib/breakdown/types'
import DropMenu from './DropMenu.vue'

/** A new Segment: blank, from the Move Library, or with the name that was searched for. */
const emit = defineEmits<{ add: [segment: Segment] }>()

const addMenu = useTemplateRef('addMenu')
const librarySearch = ref('')
const libraryMatches = computed(() => {
  const q = librarySearch.value.trim().toLowerCase()
  return state.library.filter(e => !q || e.name.toLowerCase().includes(q))
})
function addFromSearch() {
  const first = libraryMatches.value[0]
  if (first) emit('add', segmentFromMove(first))
  else if (librarySearch.value.trim()) emit('add', makeSegment({ title: librarySearch.value.trim() }))
  librarySearch.value = ''
  addMenu.value?.close()
}

const vFocus = { mounted: (el: HTMLElement) => el.focus() }
</script>

<template>
  <DropMenu ref="addMenu" label="+ Add Segment" align="right">
    <button type="button" @click="emit('add', makeSegment())"><FontAwesomeIcon :icon="faPlus" fixed-width /> Blank Segment</button>
    <div class="menu-divider" />
    <div class="menu-label">From your Move Library</div>
    <form class="search" @submit.prevent="addFromSearch">
      <input v-model="librarySearch" type="search" placeholder="Search or type a new name…" aria-label="Search Move Library" v-focus />
    </form>
    <button v-for="entry in libraryMatches" :key="entry.id" type="button" @click="emit('add', segmentFromMove(entry))">
      {{ entry.name }}
    </button>
    <button v-if="!libraryMatches.length && librarySearch.trim()" type="button" @click="addFromSearch">
      + Add “{{ librarySearch.trim() }}”
    </button>
    <div class="menu-divider" />
    <RouterLink class="menu-link" to="/library"><FontAwesomeIcon :icon="faGear" fixed-width /> Manage Move Library</RouterLink>
  </DropMenu>
</template>

<style scoped>
.search { display: flex; gap: 6px; padding: 4px 6px 6px; }
.search input { flex: 1; min-width: 0; font-size: 14px; }
</style>
