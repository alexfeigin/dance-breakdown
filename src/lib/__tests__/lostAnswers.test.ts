import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { DriveFile } from '../drive/drive'
import * as errors from '../drive/driveErrors'
import { makeBreakdown, makeSegment } from '../breakdown/seed'
import { exportBreakdown } from '../breakdown/transfer'
import type { Breakdown } from '../breakdown/types'
import { FakeDrive } from './fakeDrive'
import { views } from './fakeViews'
import { commit, crash, fakePage, fakeStorage, read, resetKv, workDb } from './fakeKv'
import { fakeLocks } from './fakeLocks'
import { driveWork, sentDocument } from '../migration/__tests__/oldFormats'

vi.mock('../kv', () => import('./fakeKv'))
// Where the app keeps video files.
vi.mock('idb-keyval', () => import('./fakeViews'))
beforeEach(() => {
  resetKv()
  views.clear()
  // A browser that has a database. Without one, the app remembers things only for the page.
  vi.stubGlobal('indexedDB', {})
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** The app after a reload: only what the browser stored is left. */
async function reload() {
  vi.resetModules()
  // Drive outlives the page, and its errors are told apart by class.
  vi.doMock('../drive/driveErrors', () => errors)
  return import('./work')
}
async function connect() {
  await reload()
  const { discoverWorkspace } = await import('../drive/drive')
  const drive = new FakeDrive(crypto.randomUUID())
  const { signal } = new AbortController()
  const target = { ...await discoverWorkspace(drive, { getItem: () => null, setItem: vi.fn() }, signal), drive, signal }
  /** The next request of this kind arrives, but its answer doesn't. */
  function lose(request: 'upload' | 'createFolder' | 'copy') {
    const send = drive[request].bind(drive) as (...args: unknown[]) => Promise<never>
    vi.spyOn(drive, request).mockImplementationOnce(async (...args: unknown[]) => {
      await send(...args)
      throw new errors.ConnectionLost()
    })
  }
  const names = (folder = target.breakdowns) => drive.files.filter(file => file.parents?.includes(folder.id) && !file.trashed).map(file => file.name)
  const content = async (id: string): Promise<Breakdown> => JSON.parse(await drive.contents.get(id)!.text()).plans[0]
  return { drive, target, lose, names, content }
}
const lesson = (fields: Partial<Breakdown> = {}) => ({ ...makeBreakdown({ title: 'Turn', patterns: [makeSegment({ title: 'A' })] }), ...fields })
const clip = new File(['recording'], 'practice.mp4', { type: 'video/mp4' })

it('lost answers make nothing twice, also after a reload and an edit', async () => {
  for (const again of ['the user saves again', 'the app goes on']) {
    const { drive, target, lose, names, content } = await connect()
    const breakdown = lesson({ folder: ['Lessons'], video: { kind: 'local', fileName: clip.name } })
    for (const request of ['upload', 'createFolder'] as const) {
      lose(request)
      await expect((await reload()).save(target, breakdown, clip), again).rejects.toThrow()
    }
    // Everything else is in Drive already, so this is the document.
    lose('upload')
    await expect((await reload()).save(target, breakdown, clip), again).rejects.toThrow()
    const [lessons] = drive.files.filter(file => file.name === 'Lessons')
    expect(names(lessons), again).toEqual(['Turn.breakdown'])

    // Edited and moved to another folder since.
    Object.assign(breakdown, { title: 'Turn 2', description: 'Edited', folder: ['Elsewhere'] })
    const app = await reload()
    // The recording is in Drive, so the app doesn't need it again.
    const { file, saved } = await (again === 'the app goes on' ? app.resumeSave(target, breakdown) : app.save(target, breakdown, clip))
    expect([names(target.videos), names(), names(lessons)], again).toEqual([['practice.mp4'], ['Lessons'], ['Turn 2.breakdown']])
    const recording = drive.files.find(item => item.name === 'practice.mp4')!
    expect(await content(file.id), again).toMatchObject({ title: 'Turn 2', description: 'Edited', video: { kind: 'drive', id: recording.id } })
    expect(saved.title, again).toBe('Turn 2')
  }

  const { drive, target, lose, names } = await connect()
  // A new folder. Asked for again after the first was deleted, it is made again.
  const add = async () => {
    await reload()
    return (await import('../drive/driveLibrary')).addFolder(target, [target.breakdowns], 'Practice', target.signal)
  }
  lose('createFolder')
  await expect(add()).rejects.toThrow()
  await add()
  expect(names()).toEqual(['Practice'])
  drive.files.find(file => file.name === 'Practice')!.trashed = true
  await add()
  expect(names()).toEqual(['Practice'])

  // One that another visit left. It arrived, so nothing is sent again.
  const other = await connect()
  const data = new Blob([sentDocument.text], { type: 'application/json' })
  const account = other.target.account.permissionId
  await other.drive.upload({ id: 'sent', create: { parent: other.target.breakdowns.id, name: 'Sent.breakdown' }, data }, other.target.signal)
  const work = driveWork(Date.now())['work:["ana","save","sent-b"]'] as object
  workDb.set(`work:["${account}","save","sent-b"]`, { ...work, account, destination: { path: [], found: [other.target.breakdowns], missing: [] } })
  const breakdown = JSON.parse(sentDocument.text).plans[0]
  const stored = vi.spyOn(other.drive.contents, 'set')
  const { file } = await (await reload()).resumeSave(other.target, breakdown)
  expect([file.id, stored.mock.calls.length]).toEqual(['sent', 0])

  // With something in it that the app didn't send, it isn't only that save any more.
  await other.drive.upload({ id: 'sent', data: new Blob([sentDocument.text.replace(/}$/, ',"library":[]}')]) }, other.target.signal)
  await expect((await reload()).resumeSave(other.target, breakdown)).rejects.toThrow('was changed there since')
})

let tabs = 0
/** The app in a tab, connected, with these Breakdowns on this browser. Only its storage, its page and Google are fakes. */
async function openTab(locks: ReturnType<typeof fakeLocks>, target: Awaited<ReturnType<typeof connect>>['target'], breakdowns: Breakdown[], hasLocks = true) {
  await reload()
  const name = 'tab ' + ++tabs
  locks.use(name)
  if (!hasLocks) vi.stubGlobal('navigator', {})
  // Files of this browser play in a page, which there is none of here.
  vi.doMock('../../composables/localVideos', () => ({ getLocalVideo: () => undefined, releaseLocalVideo: () => undefined }))
  const page = fakePage()
  const [{ createApp, effectScope }, { state }, { driveSession }, { carryOutSave }, { useUnfinishedWork }, { messages, missed, act }, { saveWork }, { routerKey }, { carryOutCopy }, { copyWork, readCopySource }] = await Promise.all([
    import('vue'), import('../../composables/localState'), import('../../composables/driveSession'), import('../../composables/saveToDrive'),
    import('../../composables/unfinishedWork'), import('../../composables/messages'), import('../drive/driveSave'), import('vue-router'), import('../../composables/copyToDrive'), import('../drive/driveCopy')])
  const tab = new AbortController()
  const workspace = { ...target, signal: tab.signal, accountSignal: tab.signal, documents: { remember() {} }, added() {}, selected() {} } as never
  state.breakdowns = breakdowns
  state.loaded = true
  driveSession.workspace.value = workspace
  const scope = effectScope()
  // It asks for the router, to open a copy.
  createApp({}).provide(routerKey, {} as never).runWithContext(() => scope.run(useUnfinishedWork))
  return {
    save: (breakdown: Breakdown, file?: File) => carryOutSave(workspace, saveWork(target, breakdown, { path: [], found: [target.breakdowns], missing: [] }, file), file),
    async copy(id: string) {
      const source = await readCopySource(target.drive, { id }, tab.signal)
      return carryOutCopy(workspace, await copyWork(target, source, 'none'), async () => {}, source)
    },
    look: () => page.window.dispatchEvent(new Event('online')),
    sending: () => messages.some(({ actions }) => actions[0]?.label === 'Cancel upload'),
    said: () => [...messages, ...missed].map(({ text }) => text).join(' | '),
    cancel() {
      const message = messages.find(({ actions }) => actions[0]?.label === 'Cancel upload')!
      return act(message, message.actions[0])
    },
    close() {
      locks.close(name)
      scope.stop()
      tab.abort()
    },
  }
}
/** Lets timers run, and the checksums and transactions that fake timers don't wait for. */
async function pass(ms = 0) {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 60; i++) await crypto.subtle.digest('SHA-256', new Uint8Array(1))
}

it('an earlier try that was changed, shared or deleted in Drive is left alone', async () => {
  const { drive, target, lose, names, content } = await connect()
  const metadata = drive.metadata.bind(drive)
  const send = async (file: DriveFile, description: string) => {
    const changed = { ...await content(file.id), description }
    await drive.upload({ id: file.id, data: new Blob([JSON.stringify(exportBreakdown(changed))]) }, target.signal)
  }
  const edit = 'Private edit'
  const cases: [title: string, since: (file: DriveFile) => unknown, told: string | undefined, theirs: string, mine: string][] = [
    ['Changed', file => send(file, 'Edited on a phone'), 'was changed there since', 'Edited on a phone', edit],
    ['Shared', file => { file.shared = true }, 'now shared', '', ''],
    ['Shared, then edited here', file => { file.shared = true }, 'now shared', '', edit],
    // Private when the app looks for it, and shared right before the newer edit is sent.
    ['Shared at the last moment', file => {
      vi.spyOn(drive, 'metadata').mockImplementation(async ref => {
        const seen = { ...await metadata(ref) }
        if (ref.id === file.id) file.shared = true
        return seen
      })
    }, 'now shared', '', edit],
    // In the trash means that it isn't wanted, so nothing has to be told.
    ['Deleted', file => { file.trashed = true }, undefined, '', edit],
  ]
  for (const [title, since, told, theirs, mine] of cases) {
    const breakdown = lesson({ title })
    lose('upload')
    await expect((await reload()).save(target, breakdown), title).rejects.toThrow()
    const earlier = drive.files.find(file => file.name === title + '.breakdown')!
    await since(earlier)
    breakdown.description = mine
    if (told) await expect((await reload()).save(target, breakdown), title).rejects.toThrow(told)
    const { file } = await (await reload()).save(target, breakdown)
    expect(file.id, title).not.toBe(earlier.id)
    expect(file.shared, title).toBe(false)
    expect((await content(earlier.id)).description, title).toBe(theirs)
    expect((await content(file.id)).description, title).toBe(mine)
    expect(names().filter(name => name === title + '.breakdown'), title).toHaveLength(told ? 2 : 1)
  }

  // The same when the app goes on by itself, wherever the tab dies while it finds that out.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => [from, to] })
  fakeStorage()
  const locks = fakeLocks()
  for (const what of ['Document', 'Video', 'Copy'] as const) for (const write of [1, 2, 3, 4]) {
    const title = what + ' ' + write
    const file = what === 'Video' ? new File([title], title + '.mp4', { type: 'video/mp4' }) : undefined
    const breakdown = lesson({ title, video: file ? { kind: 'local', fileName: file.name } : null })
    const source = what === 'Copy' ? (await (await reload()).save(target, breakdown)).file.id : undefined
    const start = () => openTab(locks, target, source ? [] : [breakdown])
    const ask = () => source ? tab.copy(source) : tab.save(breakdown, file)
    const sent = () => drive.files.filter(({ name }) => name === (file?.name ?? title + (source ? ' (copy)' : '') + '.breakdown'))
    let tab = await start()
    lose('upload')
    await ask()
    expect(sent(), title).toHaveLength(1)
    Object.assign(sent()[0], { shared: true, parents: file ? ['elsewhere'] : sent()[0].parents })
    let left = write
    commit.mockImplementation(async () => { if (!--left) crash() })
    await pass(31_000)
    // Until it died, or had nothing more to store.
    for (let i = 0; i < 5 && left > 0; i++) await pass()
    commit.mockReset().mockImplementation(async () => {})
    tab.close()
    tab = await start()
    await pass(65_000)
    expect(sent(), title).toHaveLength(1)
    // The user asks again. If nobody told them yet, the first answer does.
    await ask()
    if (sent().length === 1) await ask()
    expect(sent(), title).toHaveLength(2)
    tab.close()
    await pass()
  }

  // Two Breakdowns need the same Video. Giving up an old upload for one keeps what the other has sent since.
  const { uploadVideo } = await import('../drive/driveSave')
  const file = new File(['shared'], 'shared.mp4', { type: 'video/mp4' })
  const upload = () => uploadVideo(target, file, new AbortController().signal, vi.fn()).catch(error => error)
  const sent = () => drive.files.filter(({ name }) => name === file.name)
  lose('upload')
  await upload()
  Object.assign(sent()[0], { shared: true, parents: ['elsewhere'] })
  const [first, second] = [await upload(), await upload()]
  await errors.forgetEarlier(first)
  lose('upload')
  await upload()
  Object.assign(sent()[1], { parents: ['elsewhere'] })
  await errors.forgetEarlier(second)
  expect((await upload()).id).toBe(sent()[1].id)
  expect(sent()).toHaveLength(2)
})

it('while the browser can’t read or store what was done, nothing is sent and nothing stopped comes back', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => [from, to] })
  const storage = fakeStorage()
  const locks = fakeLocks()
  const readNote = storage.getItem.getMockImplementation()!
  const { drive, target, lose, names } = await connect()
  const broken = (what: 'read' | 'commit') => (what === 'read' ? read : commit).mockRejectedValue(new Error('Busy'))
  const works = () => { for (const fake of [read, commit]) fake.mockReset().mockImplementation(async () => {}) }
  const breakdown = lesson()
  let tab = await openTab(locks, target, [breakdown])
  const reopen = async () => {
    tab.close()
    await pass()
    tab = await openTab(locks, target, [breakdown])
  }

  // Sent, and the answer was lost. The user asks again while the browser can't read that.
  lose('upload')
  await tab.save(breakdown)
  expect(names()).toEqual(['Turn.breakdown'])
  const [first] = drive.files.filter(file => file.name === 'Turn.breakdown')
  const upload = vi.spyOn(drive, 'upload').mockClear()
  broken('read')
  await tab.save(breakdown)
  works()
  expect(tab.said()).toContain('can’t store')
  expect(upload).not.toHaveBeenCalled()
  // What was sent is still known, so an edit goes to the same file.
  breakdown.description = 'Edited'
  await reopen()
  await pass()
  expect(names()).toEqual(['Turn.breakdown'])
  expect(await drive.contents.get(first.id)!.text()).toContain('Edited')

  // A later version of the app stored what was sent, or one that isn't read any more, or it is damaged. That stays, also when everything else is reset.
  const spare = lesson({ title: 'Spare' })
  const account = target.account.permissionId
  const spareKey = `work:["${account}","save","${spare.id}"]`
  const good = { version: 1, kind: 'save', account, of: spare.id, going: false, at: Date.now(), title: 'Spare', destination: { path: [], found: [target.breakdowns], missing: [] } }
  for (const record of [{ version: 3, at: Date.now(), sent: 'elsewhere' }, { ...good, version: undefined }, { ...good, document: { hashes: ['lost'] } },
    { ...good, document: { id: 'sent', hashes: 'lost' } }, { ...good, video: { id: 'clip' } }, { ...good, destination: { path: [] } }]) {
    workDb.set(spareKey, record)
    tab.close()
    tab = await openTab(locks, target, [spare])
    await tab.save(spare)
    await (await import('../drive/workStore')).clearWork()
    expect([names(), [...workDb]], JSON.stringify(record)).toEqual([['Turn.breakdown'], [[spareKey, record]]])
    workDb.clear()
  }
  // Every other kind of work has its own claims.
  const { beginWork, clearWork, endWork, keepWork, loadWork } = await import('../drive/workStore')
  const others = Object.entries(driveWork(Date.now())).filter(([key]) => !key.includes('"save"'))
  for (const [key, value] of others) {
    const damaged = key.startsWith('claim:') ? { ...value as object, id: undefined } : key.includes('"copy"') ? { ...value as object, document: { hashes: ['lost'] } }
      : key.includes('"video"') ? { ...value as object, document: {} } : { ...value as object, name: undefined }
    for (const [stored, kept] of [[value, 0], [damaged, 1], [{ ...value as object, version: undefined }, 1]] as const) {
      workDb.set(key, stored)
      await clearWork()
      expect(workDb.size, key).toBe(kept)
    }
    workDb.clear()
  }

  // Finished while the database refuses that. The note beside it says so, and it doesn't go on again.
  // The build before this one looks for another note, so before anything goes on, the record has a version that it refuses.
  for (const [key, value] of Object.entries(driveWork(Date.now()))) {
    if (!key.startsWith('work:')) continue
    const work = value as Parameters<typeof endWork>[0]
    workDb.set(key, { ...work, going: true })
    broken('commit')
    await expect(loadWork(work), key).rejects.toThrow('can’t store')
    works()
    expect(await loadWork(work), key).toMatchObject({ going: true })
    broken('commit')
    await endWork(work)
    works()
    expect([await loadWork(work), workDb.get(key)], key).toMatchObject([{ going: false }, { version: 2 }])
    await clearWork()
    // The same for work that began here. Another tab can be the first to look, so this is what was stored, before anything loads it.
    const fresh = { ...work, going: true }
    await beginWork(fresh)
    const begun = workDb.get(key)
    await keepWork(fresh)
    broken('commit')
    await endWork(fresh)
    works()
    expect([begun, workDb.get(key)], key).toMatchObject([{ version: 2, going: true }, { version: 2, going: true }])
    expect(await loadWork(fresh), key).toMatchObject({ going: false })
    await clearWork()
  }

  // Nothing can be stored, so nothing is sent.
  const whip = lesson({ title: 'Whip' })
  broken('commit')
  await tab.save(whip)
  expect(names()).toEqual(['Turn.breakdown'])
  works()

  // Going on fails because of storage, for longer than one try. It isn't given up, and ends in one file.
  const tuck = lesson({ title: 'Tuck' })
  tab.close()
  tab = await openTab(locks, target, [tuck])
  upload.mockRejectedValueOnce(new errors.ConnectionLost())
  await tab.save(tuck)
  broken('commit')
  tuck.description = 'Edited'
  await pass(65_000)
  expect(tab.said()).toContain('Saving “Tuck” to Google Drive isn’t finished. It is still on this browser. This browser’s storage doesn’t answer right now.')
  expect(names()).toEqual(['Turn.breakdown'])
  works()
  await pass(31_000)
  expect(names()).toEqual(['Turn.breakdown', 'Tuck.breakdown'])

  // Cancelled while the database refuses that. A note beside it is all that says so.
  const spin = lesson({ title: 'Spin' })
  tab.close()
  tab = await openTab(locks, target, [spin])
  let arrive = () => {}
  upload.mockImplementationOnce((_, signal) => new Promise((_, reject) => {
    arrive = () => reject(signal.reason)
  }))
  const saving = tab.save(spin)
  await pass(1000)
  broken('commit')
  await tab.cancel()
  await pass()
  // The tab closes before Drive's answer.
  tab.close()
  works()
  for (const unreadable of [true, false]) {
    storage.getItem.mockImplementation(key => {
      if (unreadable && key.includes('stopped')) throw new Error('Unreadable')
      return readNote(key)
    })
    tab = await openTab(locks, target, [spin])
    tab.look()
    await pass(65_000)
    if (unreadable) expect(tab.said()).toContain('can’t tell whether work with Google Drive is unfinished')
    else expect(tab.said()).toBe('')
    expect(names()).not.toContain('Spin.breakdown')
    if (unreadable) tab.close()
  }
  // Its late end in the closed tab changes nothing, and neither do the claims it still stores.
  arrive()
  await saving
  await reopen()
  await pass(65_000)
  expect(names()).not.toContain('Spin.breakdown')

  // Neither can store it. This tab still knows, and other tabs wait until it is stored.
  tab.close()
  tab = await openTab(locks, target, [spin])
  upload.mockImplementationOnce((_, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
  const again = tab.save(spin)
  await pass(1000)
  broken('commit')
  storage.setItem.mockImplementation(() => { throw new Error('Full') })
  await tab.cancel()
  await again
  expect(tab.said()).toContain('could not store that this was stopped')
  // The user asks again, and that can't be stored either. Then the stop still counts.
  await tab.save(spin)
  expect(tab.said()).toContain('can’t store what it needs')
  await openTab(locks, target, [spin])
  await pass(5000)
  works()
  // One that opens now looks before this tab tries to store it again.
  await openTab(locks, target, [spin])
  await pass(65_000)
  expect(names()).not.toContain('Spin.breakdown')
  // Until the user asks for it again.
  await tab.save(spin)
  expect(names()).toContain('Spin.breakdown')

  // Without Web Locks two tabs can save the same. When the older try ends, that changes nothing for the newer one.
  const [older, newer] = [await openTab(locks, target, [whip], false), await openTab(locks, target, [whip], false)]
  upload.mockImplementationOnce((_, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
  const replaced = older.save(whip)
  await pass(1000)
  upload.mockRejectedValueOnce(new errors.ConnectionLost())
  await newer.save(whip)
  await older.cancel()
  await replaced
  expect(names()).not.toContain('Whip.breakdown')
  tab = await openTab(locks, target, [whip])
  await pass(65_000)
  expect(names().filter(name => name === 'Whip.breakdown')).toHaveLength(1)
})

it('any tab that is left goes on, also one that lost the race for it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.stubGlobal('IDBKeyRange', { bound: (from: string, to: string) => [from, to] })
  fakeStorage()
  const locks = fakeLocks()
  const { drive, target, names } = await connect()
  const upload = vi.spyOn(drive, 'upload')
  const turn = lesson()
  const both = [await openTab(locks, target, [turn]), await openTab(locks, target, [turn])]
  upload.mockRejectedValueOnce(new errors.ConnectionLost()).mockImplementationOnce(() => new Promise(() => {}))
  await both[0].save(turn)
  await pass(25_000)
  // Both look again, and storage answers both at the same moment.
  let answer = () => {}
  const storage = new Promise<void>(resolve => { answer = resolve })
  read.mockImplementation(() => storage)
  await pass(6000)
  answer()
  await pass()
  await pass(1000)
  const [sender, ...others] = both.filter(tab => tab.sending())
  expect(others).toEqual([])
  expect(upload).toHaveBeenCalledTimes(2)
  // The one that got to send closes before it is done.
  sender.close()
  // The fake tabs share one `navigator`, so its lock can count as the other tab's.
  for (const lock of [...locks.held.values()]) lock.end(false)
  await pass(31_000)
  expect(names()).toEqual(['Turn.breakdown'])
})

it('a save doesn’t go on with another Video than the user agreed to', async () => {
  const { drive, target, lose, names, content } = await connect()
  const start = async () => {
    const breakdown = lesson({ title: crypto.randomUUID(), video: { kind: 'local', fileName: clip.name } })
    await (await reload()).save(target, lesson({ video: breakdown.video }), clip)
    lose('upload')
    await expect((await reload()).save(target, breakdown, clip)).rejects.toThrow()
    return breakdown
  }
  // Its document was sent, and then someone put other bytes into the Video.
  const replaced = await start()
  const count = names().length
  const recording = drive.files.find(file => file.name === clip.name)!
  await drive.upload({ id: recording.id, data: new Blob(['another recording']) }, target.signal)
  await expect((await reload()).resumeSave(target, replaced)).rejects.toThrow('changed or deleted')
  // With the file opened again, it goes there once more.
  const { file } = await (await reload()).save(target, replaced, clip)
  expect((await content(file.id)).video).not.toMatchObject({ id: recording.id })
  expect(names()).toHaveLength(count)

  // Removed from the Breakdown here.
  const removed = await start()
  removed.video = null
  await expect((await reload()).resumeSave(target, removed)).rejects.toThrow('Video was changed')
})
