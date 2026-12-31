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
  /** Every [key, value] of a store. */
  const stored = async (name, objectStore) => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open(name)
      // There is none yet. Making one without its object store would keep the app from ever storing anything.
      request.onupgradeneeded = () => request.transaction.abort()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => request.error?.name === 'AbortError' ? resolve(undefined) : reject(request.error)
    })
    if (!database) return []
    const store = database.transaction(objectStore).objectStore(objectStore)
    const read = request => new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())])
    database.close()
    return keys.map((key, i) => [String(key), values[i]])
  }
  for (const [key, value] of await stored('wcs-sequence-planner', 'kv')) {
    const kind = key.split(':')[0]
    if (key === 'records') count('marker', value)
    else if (key === 'plans' || key === 'library') (counts['old lists'] ??= {})[key] = list(value).length
    else if (key.includes(':') && Object.hasOwn(kinds, kind)) kinds[kind](value)
    else count('unknown key', undefined)
  }
  for (const [key, value] of await stored('dance-breakdown-work', 'work')) count(key.startsWith('claim:') ? 'claim' : 'work', value)

  /*
   * What Drive had when this browser last looked, until Disconnect. `earlier version` is what a build before #130 noted
   * of a document that isn't read any more. `not read` are listed Breakdowns that nobody opened here, or that can't be read.
   */
  const add = (kind, name) => {
    counts[kind] ??= {}
    counts[kind][name] = (counts[kind][name] ?? 0) + 1
  }
  const listed = new Set()
  const read = new Set()
  for (const [key, value] of await stored('dance-breakdown-drive', 'views')) {
    const [account, kind] = key.split('/')
    const document = /^document-(\d+)$/.exec(kind)
    if (document) {
      const name = value?.older ? 'earlier version, ' + value.older : 'version ' + document[1]
      read.add(account + '/' + value?.file?.id)
      add('Drive document', name)
      if (location.hash.split(/[/?]/)[2] === value?.file?.id) add('the one on this page', name)
    } else if (kind === 'document') add('old preview', 'any')
    else {
      if (kind === 'shared') count('shared entry', value)
      for (const file of [value, ...list(value?.files)]) if (file?.mimeType === 'application/json' || file?.name?.endsWith('.breakdown')) listed.add(account + '/' + file.id)
    }
  }
  for (const file of listed) if (!read.has(file)) add('Drive document', 'not read')

  for (const key of Object.keys(localStorage)) {
    if (key.startsWith('wcs-sequence-planner:drive:draft:')) {
      let draft
      try { draft = JSON.parse(localStorage.getItem(key)) } catch { draft = { draftVersion: 'damaged', schemaVersion: 'damaged' } }
      count('draft', { version: draft?.draftVersion })
      count('draft > document', { version: draft?.schemaVersion })
      continue
    }
    if (key !== 'wcs-sequence-planner:pending' && !key.startsWith('wcs-sequence-planner:pending:')) continue
    let save
    try { save = JSON.parse(localStorage.getItem(key)) } catch { save = { version: 'damaged' } }
    count('Pending Save', save)
  }
  return counts
})()
