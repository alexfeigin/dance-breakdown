import { shallowRef } from 'vue'
import { accountName, children, type DriveFile } from '../lib/drive/drive'
import { findDestination, type Destination } from '../lib/drive/driveFolders'
import { outcomeOf } from '../lib/drive/driveOnce'
import { saveLocal, saveWork, VideoNeeded } from '../lib/drive/driveSave'
import { pathLabel } from '../lib/breakdown/folders'
import type { Breakdown, DriveReference } from '../lib/breakdown/types'
import { explain } from '../lib/userFacingError'
import { about, breakdownTitle, quoted } from '../lib/wording'
import type { SaveWork } from '../lib/drive/workState'
import { dropFile } from '../lib/drive/workStore'
import { askChoice } from './confirmation'
import { driveSession } from './driveSession'
import type { Workspace } from './driveWorkspace'
import * as driveWork from './driveWork'
import { getLocalVideo, releaseLocalVideo } from './localVideos'
import { during, tell } from './messages'
import { isShown } from './localUrls'
import { removeSavedLocal, waitingVersion } from './store'
import { state } from './localState'
import { itemName } from '../lib/drive/driveLibrary'
import { useLifetime } from './lifetime'
import { untilAny } from '../lib/signals'

/** It can be deleted from its tile, or in another tab, at any point of a save. */
const stored = (breakdown: Breakdown) => state.breakdowns.includes(breakdown)
const listed = (names: string[]) => names.map(quoted).join(' and ')

/** Several folders look the same, so say what is in each. */
async function contents(target: Workspace, folder: DriveFile, signal: AbortSignal) {
  const names = (await children(target.drive, folder.id, signal)).map(itemName)
  return !names.length ? 'Nothing in it that this app can see' : names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '')
}

function describe({ path, found, missing, shared }: Destination, title: string, account: string) {
  const place = pathLabel([...found.map(folder => folder.name), ...missing])
  const notes = shared
    ? ['It can’t go into “' + pathLabel(path) + '”, because other people can open “' + shared.name + '” and a new save is private. You can move it there afterwards.']
    : missing.length ? [(missing.length > 1 ? 'The folders ' + listed(missing) + ' will be created.' : 'The folder ' + listed(missing) + ' will be created.')
      + ' If you made ' + quoted(missing[0]) + ' in Google Drive yourself, choose it below, because this app can’t see it yet.'] : []
  return ['Save “' + title + '” to “' + place + '” in ' + account + '?', ...notes,
    'The browser copy will be removed only after the save succeeds. Your source Video stays on this device.'].join('\n\n')
}

/** Shows where the save goes, until the user agrees. Undefined when it is cancelled. */
async function confirmPlace(target: Workspace, { title, folder: path = [] }: Breakdown, signal: AbortSignal) {
  const account = accountName(target.account)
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

/** The Local Breakdown on screen just became this Drive Breakdown. The app goes there. */
export const movedToDrive = shallowRef<DriveFile>()
export const savingNow = driveWork.savingNow

const inBrowser = (work: SaveWork) => state.breakdowns.find(({ id }) => id === work.of)
/** The user can open another file for it meanwhile. After a reload none is open. */
function sameVideo({ of, file }: SaveWork) {
  const open = getLocalVideo(of)?.file
  return !open || (!!file && open.name === file.name && open.size === file.size && open.lastModified === file.lastModified)
}
const copyKept = ' It is still on this browser.'

/** Save it, or go on with that after a fault, and say what came of it. Every step can be repeated. */
export async function carryOutSave(target: Workspace, work: SaveWork, file?: File, continued = false) {
  const { accountSignal } = target
  const ending = await driveWork.carryOut(target, work, {
    text: ({ title }) => (continued ? 'Going on with saving “' : 'Saving “') + breakdownTitle(title) + '” to Google Drive…', cancel: 'Cancel upload', file, continued,
    async run(work, { keep, signal, report, file }) {
      const original = inBrowser(work)
      if (!original) {
        // Deleted, or removed by an earlier try that had finished everything else.
        const { file: sent } = await outcomeOf(target.drive, work.document, signal)
        if (sent) return { file: sent, removed: true, folders: [], original }
        return
      }
      const result = await saveLocal(target, work, () => {
        if (!stored(original)) throw new BreakdownGone()
        return original
      }, file, async () => {
        await keep()
        if (work.video) await dropFile(work)
      }, signal, report)
      signal.throwIfAborted()
      target.documents.remember(result.file, result.breakdown)
      // The tiles can miss any folder on the way: made now, by an earlier try, or by hand and just chosen.
      result.folders.forEach((folder, i) => { if (i) target.added(folder, result.folders.slice(0, i)) })
      if (result.folders.length) target.added(result.file, result.folders)
      const shown = isShown(original)
      const removed = await removeSavedLocal(original, result.saved, () => !signal.aborted && sameVideo(work))
      if (removed) {
        void releaseLocalVideo(work.of)
        if (shown) movedToDrive.value = result.file
      }
      // A copy deleted elsewhere during the upload needs no removal.
      return { file: result.file, folders: result.folders, removed: removed || !stored(original), original }
    },
  })
  const title = breakdownTitle(work.title)
  if (ending.state === 'waiting' || ending.state === 'gone') return
  if (ending.state === 'busy') return void tell('“' + title + '” is already being saved to Google Drive in another tab.')
  if (ending.state === 'done') {
    const { value } = ending
    if (!value) return void tell(gone(title), { tone: 'warning', signal: accountSignal })
    if (!value.removed) {
      return void tell('“' + title + '” is saved to Drive. The browser copy was kept because it changed or storage could not be verified. '
        + 'Saving changes from this browser copy creates a new Drive document.', { tone: 'warning', signal: accountSignal })
    }
    return void tell('“' + title + '” saved to Google Drive.' + (value.original && !value.folders.length ? ' It is in another folder there, from an earlier try.' : ''),
      { signal: accountSignal })
  }
  if (ending.state === 'stopped') {
    return void tell('Saving “' + title + '” to Google Drive was stopped. Part of it may be there already, and saving again uses that.' + copyKept,
      { tone: 'warning', signal: accountSignal })
  }
  const { cause } = ending
  if (cause instanceof BreakdownGone) return void tell(gone(title), { tone: 'warning', signal: accountSignal })
  if (cause instanceof VideoNeeded && continued) {
    return void tell('“' + title + '” is not completely saved to Google Drive, because the page closed meanwhile and this browser could not keep its Video. '
      + cause.message + copyKept, { tone: 'warning', signal: accountSignal })
  }
  tell(about(title, (explain(cause) ?? 'It isn’t confirmed that it was saved to Google Drive. Trying again uses what is there.') + copyKept), { tone: 'error', signal: accountSignal })
}
class BreakdownGone extends Error {}
const gone = (title: string) => '“' + title + '” was deleted on this browser, so the app stopped saving it to Google Drive.'

/** Asks where a Local Breakdown goes in Drive, and saves it there. For the editor and for a tile's menu. */
export function useSaveToDrive() {
  // The questions belong to the page. The save doesn't.
  const page = useLifetime()
  let asking = false

  /** Without a connection this opens Google's window, so call it directly from the click. */
  async function save(original: Breakdown) {
    if (waitingVersion(original)) {
      return void tell('“' + breakdownTitle(original.title) + '” was changed in two places. Open it and choose a version, then save it to Google Drive.', { tone: 'warning' })
    }
    const blocked = () => asking || !!savingNow.value || page.aborted || !stored(original)
    if (blocked()) return
    const target = driveSession.workspace.value ?? await driveSession.connect()
    // Closed, refused or cancelled, which the session tells. The page can be left meanwhile, or another save begun.
    if (!target || blocked()) return
    const title = breakdownTitle(original.title)
    const file = getLocalVideo(original.id)?.file
    if (original.video?.kind === 'local' && !file) {
      return void tell('“' + title + '” is not saved to Google Drive yet, because its Video isn’t open. Re-open the Video in the editor, then save again.', { tone: 'warning' })
    }
    const signal = untilAny(page, target.signal)
    asking = true
    try {
      const destination = await confirmPlace(target, original, signal)
      if (!destination || signal.aborted) return
      if (!stored(original)) return void tell(gone(title), { tone: 'warning' })
      void carryOutSave(target, saveWork(target, original, destination, file), file)
    } catch (cause) {
      if (signal.aborted) return
      tell(about(title, (explain(cause) ?? 'Could not check your folders in Drive. Try again.') + copyKept), { tone: 'error', signal: target.accountSignal })
    } finally {
      asking = false
    }
  }
  return { save, saving: savingNow }
}
