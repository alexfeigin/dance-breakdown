/** One at a time across tabs. A browser without Web Locks can't promise that. */
export function exclusively<T>(name: string, signal: AbortSignal, task: () => Promise<T>): Promise<T> {
  return navigator.locks ? navigator.locks.request(name, { signal }, task) as Promise<T> : task()
}
