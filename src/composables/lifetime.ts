import { onBeforeUnmount } from 'vue'

/** Ends when the component that calls this leaves the page. For what it began and nobody else needs. */
export function useLifetime() {
  const lifetime = new AbortController()
  onBeforeUnmount(() => lifetime.abort())
  return lifetime.signal
}
