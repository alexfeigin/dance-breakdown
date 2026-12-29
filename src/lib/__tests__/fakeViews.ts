/** The Drive view database, in memory. Use with `vi.mock('idb-keyval', () => import('./fakeViews'))`. */
export const views = new Map<string, unknown>()
/** Set to make the browser refuse to read it. */
export const database = { failRead: false }

// One transaction at a time, with the requests the app makes in it.
export const createStore = () => async (_mode: string, run: (store: object) => unknown) => run({
  transaction: {},
  get: (key: string) => ({ result: views.get(key), set onsuccess(done: () => void) { done() } }),
  delete: (key: string) => { views.delete(key) },
  put: (value: unknown, key: string) => { views.set(key, value) },
  getAll: ([from, to]: [string, string]) => ({
    result: [...views].filter(([key]) => key >= from && key <= to).map(([, value]) => value),
    set onsuccess(done: () => void) { done() },
  }),
})
export const promisifyRequest = async (request: { result?: unknown }) => request.result
export const entries = async () => {
  if (database.failRead) throw new DOMException('Blocked', 'UnknownError')
  return [...views]
}
export const set = async (key: string, value: unknown) => { views.set(key, value) }
export const del = async (key: string) => { views.delete(key) }
export const clear = async () => { views.clear() }
export const get = async (key: string) => views.get(key)
export const keys = async () => [...views.keys()]
