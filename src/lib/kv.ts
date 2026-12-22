import { createStore, promisifyRequest } from 'idb-keyval'

/**
 * Run `change` on everything in an object store, inside one read-write
 * transaction. Other tabs wait, so nothing changes between the read and the
 * write. `change` is synchronous and edits the map: entries it sets, replaces
 * or deletes are written together. If it throws, nothing is written.
 */
export type Transact = <T>(change: (values: Map<string, unknown>) => T) => Promise<{ result: T; wrote: boolean }>

export function openKv(database: string, objectStore: string): Transact {
  let store: ReturnType<typeof createStore> | undefined
  return async change => {
    // Resolves when the database opens. Separate keys in the existing object store need no
    // version upgrade, which a tab running an older version of the app could block.
    store ??= createStore(database, objectStore)
    return store('readwrite', async objects => {
      const { transaction } = objects
      const committed = promisifyRequest(transaction)
      // Reported below. A failed read must not also surface as an unhandled rejection.
      committed.catch(() => {})
      const [keys, stored] = await Promise.all([promisifyRequest(objects.getAllKeys()), promisifyRequest(objects.getAll())])
      const before = new Map(keys.map((key, i) => [String(key), stored[i] as unknown]))
      const values = new Map(before)
      let result
      let wrote = false
      try {
        result = change(values)
        for (const [key, value] of values) {
          if (before.has(key) && before.get(key) === value) continue
          objects.put(value, key)
          wrote = true
        }
        for (const key of before.keys()) {
          if (values.has(key)) continue
          objects.delete(key)
          wrote = true
        }
      } catch (error) {
        transaction.abort()
        throw error
      }
      // A successful put is not a commit: the transaction can still run out of space.
      await committed
      return { result, wrote }
    })
  }
}
