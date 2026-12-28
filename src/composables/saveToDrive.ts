import { onBeforeUnmount, ref } from 'vue'
import { children, type DriveFile } from '../lib/drive'
import { saveLocal } from '../lib/driveDocuments'
import { findDestination, type Destination } from '../lib/driveFolders'
import { pathLabel } from '../lib/folders'
import type { Breakdown, DriveReference } from '../lib/types'
import { explain } from '../lib/userFacingError'
import { about, breakdownTitle } from '../lib/wording'
import { askChoice } from './confirmation'
import { driveSession, type Workspace } from './drive'
import { getLocalVideo, releaseLocalVideo } from './localVideos'
import { during, tell } from './messages'
import { removeSavedLocal, state } from './store'

/** It can be deleted from its tile, or in another tab, at any point of a save. */
const stored = (breakdown: Breakdown) => state.breakdowns.includes(breakdown)
const quoted = (names: string[]) => names.map(name => '“' + name + '”').join(' and ')

/** Several folders look the same, so say what is in each. */
async function contents(target: Workspace, folder: DriveFile, signal: AbortSignal) {
  const names = (await children(target.drive, folder.id, signal)).map(file => file.name.replace(/\.breakdown$/, ''))
  return !names.length ? 'Nothing in it that this app can see' : names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '')
}

function describe({ path, found, missing, shared }: Destination, title: string, account: string) {
  const place = pathLabel([...found.map(folder => folder.name), ...missing])
  const notes = shared
    ? ['It can’t go into “' + pathLabel(path) + '”, because other people can open “' + shared.name + '” and a new save is private. You can move it there afterwards.']
    : missing.length ? [(missing.length > 1 ? 'The folders ' + quoted(missing) + ' will be created.' : 'The folder ' + quoted(missing) + ' will be created.')
      + ' If you made ' + quoted(missing.slice(0, 1)) + ' in Google Drive yourself, choose it below, because this app can’t see it yet.'] : []
  return ['Save “' + title + '” to “' + place + '” in ' + account + '?', ...notes,
    'The browser copy will be removed only after the save succeeds. Your source Video stays on this device.'].join('\n\n')
}

/** Shows where the save goes, until the user agrees. Undefined when it is cancelled. */
async function confirmPlace(target: Workspace, { title, folder: path = [] }: Breakdown, signal: AbortSignal) {
  const account = target.account.emailAddress || target.account.displayName || 'the connected account'
  /** The folders the user picked, by their position in the path. */
  const chosen: (DriveReference | undefined)[] = []
  for (;;) {
    const find = () => findDestination(target, path, chosen, signal)
    const destination = path.length ? await during('Checking your folders in Drive…', find, { signal }) : await find()
    const { found, missing, several } = destination
    const parent = found.at(-1)!
    const next = found.length - 1
    const choices = several && await Promise.all(several.map(async folder =>
      ({ value: folder.id, label: folder.name, detail: await contents(target, folder, signal) })))
    const answer = await askChoice(choices ? {
      title: 'Which folder?', choices, action: 'Use this folder',
      message: '“' + parent.name + '” in Google Drive has several folders named “' + path[next] + '”. Choose where to save “' + title + '”.',
    } : {
      title: 'Save to Google Drive?', message: describe(destination, title, account), action: 'Save to Drive',
      alternative: missing.length ? 'Choose an existing folder' : undefined,
    }, signal)
    if (!answer) return
    // The dialog is closed by now. Google Picker would be behind it.
    if (answer.alternative) chosen[next] = await target.pickFolder(signal, parent.id)
    else if (several) chosen[next] = several.find(folder => folder.id === answer.choice)
    else return destination
  }
}

/** Moves a Local Breakdown to Drive. For the editor and for a tile's menu. A save stops when the page that started it is left. */
export function useSaveToDrive() {
  /** The Breakdown that is being saved. */
  const saving = ref<string>()
  let attempt: AbortController | undefined
  let here = true
  onBeforeUnmount(() => {
    here = false
    attempt?.abort()
  })

  /** Without a connection this opens Google's window, so call it directly from the click. `saved` hears of the new file. */
  async function save(original: Breakdown, saved: (file: DriveFile) => unknown) {
    if (saving.value || !stored(original)) return
    const target = driveSession.workspace.value ?? await driveSession.connect()
    // Closed, refused or cancelled, which the session tells. The page can be left meanwhile, or another save begun.
    if (!target || !here || saving.value || !stored(original)) return
    const title = breakdownTitle(original.title)
    const snapshot: Breakdown = JSON.parse(JSON.stringify(original))
    const file = getLocalVideo(original.id)?.file
    if (snapshot.video?.kind === 'local' && !file) {
      return void tell('“' + title + '” is not saved to Google Drive yet, because its Video isn’t open. Re-open the Video in the editor, then save again.', { tone: 'warning' })
    }
    const controller = attempt = new AbortController()
    const signal = AbortSignal.any([controller.signal, target.signal])
    const { accountSignal } = target
    saving.value = original.id
    let sending = false
    try {
      const destination = await confirmPlace(target, snapshot, signal)
      if (!destination || signal.aborted) return
      if (!stored(original)) return void tell('“' + title + '” was deleted, so it was not saved to Google Drive.', { tone: 'warning' })
      sending = true
      const result = await during('Preparing save…', report => saveLocal(target, snapshot, file, signal, report, destination),
        { actions: [{ label: 'Cancel upload', run: () => controller.abort() }], signal: accountSignal })
      signal.throwIfAborted()
      target.documents.remember(result.file, result.breakdown)
      // The tiles can miss any folder on the way: made now, by an earlier try, or by hand and just chosen.
      result.folders.forEach((folder, i) => { if (i) target.added(folder, result.folders.slice(0, i)) })
      target.added(result.file, result.folders)
      const removed = await removeSavedLocal(original, snapshot, () =>
        !signal.aborted && target === driveSession.workspace.value && file === getLocalVideo(original.id)?.file)
      // A copy deleted elsewhere during the upload needs no removal.
      if (!removed && stored(original)) {
        return void tell('“' + title + '” is saved to Drive. The browser copy was kept because it changed or storage could not be verified. '
          + 'Saving changes from this browser copy creates a new Drive document.', { tone: 'warning', signal: accountSignal })
      }
      releaseLocalVideo(original.id)
      tell('Saved to Google Drive', { signal: accountSignal })
      await saved(result.file)
    } catch (cause) {
      // Cancelled while choosing the folder. Nothing was sent.
      if (!sending && signal.aborted) return
      // If the user stopped it, Drive may still have part of it.
      tell(about(title, (explain(cause) ?? 'Save interrupted. Check Drive and retry.') + (stored(original) ? ' Browser copy kept.' : '')),
        { tone: controller.signal.aborted ? 'warning' : 'error', signal: accountSignal })
    } finally {
      saving.value = undefined
    }
  }
  return { save, saving }
}
