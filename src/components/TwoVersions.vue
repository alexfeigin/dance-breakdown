<script setup lang="ts">
import { computed } from 'vue'
import { ask } from '../composables/confirmation'
import { useLifetime } from '../composables/lifetime'
import type { Breakdown } from '../lib/breakdown/types'
import { differences } from '../lib/breakdown/versions'
import { untilAny } from '../lib/signals'
import { breakdownTitle } from '../lib/wording'

/*
 * A Breakdown that was changed in two places. The user keeps one of the two versions, and the other one goes. Nothing
 * is replaced before that. The question stays on the page until it is answered, and says the same wherever the
 * Breakdown is kept.
 */
interface Version { label: string; breakdown: Breakdown; unavailable?: string }
const props = defineProps<{ first: Version; second: Version; busy?: boolean; signal?: AbortSignal }>()
const emit = defineEmits<{ keep: [version: 'first' | 'second'] }>()
const versions = computed(() => (['first', 'second'] as const).map(key => ({ key, ...props[key] })))
/** The question goes with the panel, such as when one of the versions is gone. */
const lifetime = useLifetime()
const different = computed(() => differences(props.first.breakdown, props.second.breakdown))
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
const changed = ({ updatedAt }: Breakdown) => updatedAt ? 'Changed ' + dates.format(updatedAt) : ''

async function keep(key: 'first' | 'second') {
  const [kept, other] = key === 'first' ? [props.first, props.second] : [props.second, props.first]
  // What the user compared can change while the question is open.
  const seen = JSON.stringify([kept.breakdown, other.breakdown])
  if (!await ask({
    title: 'Keep this version?',
    message: `${kept.label} of “${breakdownTitle(kept.breakdown.title)}” stays. ${other.label} is replaced, and can’t be brought back.`,
    action: 'Keep this version', destructive: true,
  }, untilAny(props.signal, lifetime))) return
  const now = key === 'first' ? [props.first, props.second] : [props.second, props.first]
  if (JSON.stringify(now.map(version => version.breakdown)) === seen) emit('keep', key)
}
</script>

<template>
  <section class="two-versions panel" aria-labelledby="two-versions">
    <h2 id="two-versions">This Breakdown was changed in two places</h2>
    <p>Choose the version to keep. The other one goes. Until then both are safe, and neither can be edited.</p>
    <div class="versions">
      <div v-for="version in versions" :key="version.key" role="group" :aria-label="version.label">
        <h3>{{ version.label }}</h3>
        <p class="muted">{{ changed(version.breakdown) }}</p>
        <dl v-if="different.length">
          <template v-for="(item, i) in different" :key="i">
            <dt>{{ item[version.key].what }}</dt>
            <dd>{{ item[version.key].is }}</dd>
          </template>
        </dl>
        <p v-if="version.unavailable" class="muted">{{ version.unavailable }}</p>
        <button type="button" class="primary" :disabled="busy || !!version.unavailable" @click="keep(version.key)">Keep this version</button>
      </div>
    </div>
    <p v-if="!different.length" class="muted">Both say the same. Only the time is different.</p>
  </section>
</template>

<style scoped>
.two-versions { width: calc(100% - 28px); max-width: 1212px; margin: 12px auto; padding: 16px 18px; }
h2 { margin: 0 0 4px; font-size: 18px; }
p { margin: 0 0 10px; }
.versions { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.versions > div { display: flex; flex-direction: column; min-width: 0; padding: 12px 14px; border: 1px solid var(--line); border-radius: var(--radius); overflow-wrap: anywhere; }
h3 { margin: 0; font-size: 15px; }
dl { margin: 0 0 12px; max-height: 40vh; overflow: auto; font-size: 14px; }
dt { color: var(--muted); font-size: 13px; }
dd { margin: 0 0 8px; white-space: pre-line; }
.versions button { margin-top: auto; align-self: start; }
@media print { .two-versions { display: none; } }
@media (max-width: 600px) {
  .versions { grid-template-columns: 1fr; }
}
</style>
