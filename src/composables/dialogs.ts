import { computed, shallowReactive } from 'vue'

/** The open dialogs of the app, the last one in front. Only `AppDialog.vue` changes this. */
export const dialogs = shallowReactive<HTMLDialogElement[]>([])
/** Everything outside of it can't be used while it is open. */
export const frontDialog = computed(() => dialogs.at(-1))
