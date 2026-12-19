export function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try {
      return crypto.randomUUID()
    } catch {
      /* insecure context (e.g. file://) — fall through */
    }
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10)
}
