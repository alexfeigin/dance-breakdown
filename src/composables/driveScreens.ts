import { computed, nextTick, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { driveEdits } from './driveEdits'
import type { Screen } from './openBreakdown'

export type Mode = Exclude<Screen, 'print'>

/** Keeps the screen of a Drive Breakdown and the address in step. Edit and Cut need the right to edit, and that no other tab does. */
export function useDriveScreens(page: {
  fileId: string
  /** From the address. */
  screen(): string | undefined
  edits: ReturnType<typeof driveEdits>
  lifetime: AbortSignal
  /** The address asks for another screen. */
  moving(): void
}) {
  const router = useRouter()
  const { sync: { file, editable }, editing } = page.edits
  /** The mode underneath stays for the way back. */
  const printing = computed(() => page.screen() === 'print')
  /** What the address asks for. */
  const requested = computed<Mode>(() => {
    const screen = page.screen()
    return screen === 'edit' || screen === 'cut' ? screen : 'view'
  })
  /** What is on screen. */
  const mode = ref<Mode>('view')
  const address = (to: Screen) => ({
    name: 'drive', params: { fileId: page.fileId, screen: to === 'view' ? undefined : to }, query: router.currentRoute.value.query,
  })

  /** Show what the address asks for, if that is possible. Otherwise the address changes to what is shown. */
  async function follow() {
    if (printing.value || !file.value) return
    page.moving()
    // Moving on to View mode also ends the wait for another tab.
    if (requested.value === 'view') editing.cancel()
    if (requested.value === 'view' || mode.value !== 'view') {
      mode.value = requested.value
      return
    }
    // Without the right to edit, no other tab is asked to stop.
    if (!editable.value) return fallBack('view')
    if (editing.waiting.value) return
    // The user can go elsewhere while another tab hands over.
    await editing.claim(() => { if (editable.value) mode.value = requested.value })
    if (mode.value === 'view') await fallBack('view')
  }
  watch(page.screen, follow)
  /** The screen in the address can't be shown any more. Without the Breakdown it stays there, for when that is back. */
  async function fallBack(to: Mode) {
    mode.value = to
    // A question of the screen that goes would keep the page where it is.
    await nextTick()
    if (page.lifetime.aborted || printing.value || !file.value || requested.value === to) return
    await router.replace(address(to))
  }
  function go(to: Screen) {
    // Already asked for, and then taken away.
    if (to === requested.value && !printing.value && to !== mode.value) void follow()
    else void router.push(address(to))
  }
  return { printing, mode, address, follow, fallBack, go }
}
