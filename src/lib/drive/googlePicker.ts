import { folderType } from './drive'
import { DriveError } from './driveErrors'
import type { DriveReference } from '../breakdown/types'

interface Picker { setVisible(visible: boolean): void; dispose(): void }
interface Builder {
  setOAuthToken(token: string): Builder
  setDeveloperKey(key: string): Builder
  setAppId(id: string): Builder
  addView(view: unknown): Builder
  enableFeature(feature: string): Builder
  setCallback(callback: (data: { action: string; docs?: DriveReference[] }) => void): Builder
  build(): Picker
}
interface View {
  setFileIds(ids: string): View
  setIncludeFolders(include: boolean): View
  setSelectFolderEnabled(enabled: boolean): View
  setMimeTypes(types: string): View
  setParent(id: string): View
}
interface PickerAPI {
  PickerBuilder: new () => Builder
  Feature: { MULTISELECT_ENABLED: string }
  DocsView: new () => View
}
const host = globalThis as typeof globalThis & {
  gapi?: { load(name: string, options: { callback(): void; onerror(): void; timeout: number; ontimeout(): void }): void }
  google?: { picker?: PickerAPI }
}
let loading: Promise<void> | undefined
function preparePicker() {
  if (host.google?.picker) return
  loading ??= new Promise<void>((resolve, reject) => {
    const fail = () => reject(new DriveError('Could not load Google Picker. Check your connection and retry.'))
    function load() {
      if (!host.gapi) return fail()
      host.gapi.load('picker', { callback: resolve, onerror: fail, timeout: 15000, ontimeout: fail })
    }
    if (host.gapi) return load()
    const script = document.createElement('script')
    script.src = 'https://apis.google.com/js/api.js'
    script.onload = load
    script.onerror = fail
    document.head.append(script)
  }).finally(() => { loading = undefined })
  return loading
}

/**
 * Asks the user to select files, which also authorizes the app to open them.
 * With linked IDs, one window offers exactly those files and any of them may be
 * selected. Without, the user browses Drive for one file. Cancelling returns
 * nothing selected.
 */
export function pickFiles(token: string, signal: AbortSignal, linkedIds: readonly string[] = []) {
  return openPicker(token, signal, view => linkedIds.length ? view.setFileIds(linkedIds.join(',')) : view.setIncludeFolders(true), linkedIds)
}

/** Asks for one folder directly inside `parent`. It authorizes the app to see that folder, but not what the user made in it. */
export async function pickFolder(token: string, signal: AbortSignal, parent: string): Promise<DriveReference | undefined> {
  return (await openPicker(token, signal, view => view.setIncludeFolders(true).setSelectFolderEnabled(true)
    .setMimeTypes(folderType).setParent(parent)))[0]
}

async function openPicker(token: string, signal: AbortSignal, show: (view: View) => View, linkedIds: readonly string[] = []) {
  const { VITE_DRIVE_KEY: key, VITE_DRIVE_PROJECT: project } = import.meta.env
  if (!key || !project) throw new DriveError('Google Picker is not configured on this site.')
  await preparePicker()
  signal.throwIfAborted()
  const api = host.google!.picker!
  return new Promise<DriveReference[]>((resolve, reject) => {
    function close() {
      signal.removeEventListener('abort', abort)
      picker.dispose()
    }
    function abort() {
      close()
      reject(signal.reason)
    }
    const builder = new api.PickerBuilder().setOAuthToken(token).setDeveloperKey(key).setAppId(project)
    builder.addView(show(new api.DocsView()))
    if (linkedIds.length > 1) builder.enableFeature(api.Feature.MULTISELECT_ENABLED)
    const picker = builder.setCallback(data => {
      if (signal.aborted || data.action === 'loaded') return
      close()
      if (data.action === 'cancel') return resolve([])
      const files = data.docs ?? []
      if (data.action !== 'picked' || !files.length
        || files.some(file => !file.id || (linkedIds.length && !linkedIds.includes(file.id)))) {
        return reject(new DriveError('Selection failed. Choose the linked file and retry.'))
      }
      resolve(files.map(({ id, resourceKey }) => ({ id, resourceKey })))
    }).build()
    signal.addEventListener('abort', abort, { once: true })
    picker.setVisible(true)
  })
}
