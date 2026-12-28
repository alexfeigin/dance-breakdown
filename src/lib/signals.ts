/** Ends with the first of these that ends. */
export const untilAny = (...signals: (AbortSignal | undefined)[]) => AbortSignal.any(signals.filter(signal => !!signal))

/** For work of which only the newest try counts, such as loading what the user chose last. */
export function newestOnly() {
  let current: AbortController | undefined
  return {
    /** Ends the try before this one. The signal of the new one ends with any of `until` too. */
    begin(...until: (AbortSignal | undefined)[]) {
      current?.abort()
      current = new AbortController()
      return untilAny(current.signal, ...until)
    },
    end() { current?.abort() },
  }
}
