/*
 * Which versions the data on this browser has (ADR 0004). Paste it into the console on the app's page, also of an older
 * build or when the app couldn't read its data. It only reads, and answers with counts: no titles, IDs or text.
 */
(async () => {
  const counts = {}
  const count = (kind, item) => {
    const version = item?.version
    const name = version === undefined ? 'no version' : Number.isInteger(version) ? 'version ' + version : 'invalid'
    counts[kind] ??= {}
    counts[kind][name] = (counts[kind][name] ?? 0) + 1
  }
  const list = value => Array.isArray(value) ? value : []
  const choice = (kind, item) => {
    count(kind, item)
    count(kind + ' > record', item?.record)
  }
  const kinds = {
    breakdown: item => count('breakdown', item),
    move: item => count('move', item),
    folder: item => count('folder', item),
    choice: item => choice('choice', item),
    trash: item => {
      count('trash', item)
      list(item?.breakdowns).forEach(record => count('trash > breakdown', record))
      list(item?.folders).forEach(record => count('trash > folder', record))
      list(item?.choices).forEach(other => choice('trash > choice', other))
    },
  }
  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('wcs-sequence-planner')
    // There is none yet. Making one without its object store would keep the app from ever storing anything.
    request.onupgradeneeded = () => request.transaction.abort()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => request.error?.name === 'AbortError' ? resolve(undefined) : reject(request.error)
  })
  if (database) {
    const store = database.transaction('kv').objectStore('kv')
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())])
    database.close()
    keys.forEach((key, i) => {
      const kind = String(key).split(':')[0]
      if (key === 'records') count('marker', values[i])
      else if (key === 'plans' || key === 'library') (counts['old lists'] ??= {})[key] = list(values[i]).length
      else if (String(key).includes(':') && Object.hasOwn(kinds, kind)) kinds[kind](values[i])
      else count('unknown key', undefined)
    })
  }
  for (const key of Object.keys(localStorage)) {
    if (key !== 'wcs-sequence-planner:pending' && !key.startsWith('wcs-sequence-planner:pending:')) continue
    let save
    try { save = JSON.parse(localStorage.getItem(key)) } catch { save = { version: 'damaged' } }
    count('Pending Save', save)
  }
  return counts
})()
