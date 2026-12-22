import { DriveError } from './driveResponse'
import type { DriveReference } from './types'

interface Picker { setVisible(visible: boolean): void; dispose(): void }
interface Builder {
  setOAuthToken(token: string): Builder
  setDeveloperKey(key: string): Builder
  setAppId(id: string): Builder
  addView(view: unknown): Builder
  setCallback(callback: (data: { action: string; docs?: DriveReference[] }) => void): Builder
  build(): Picker
}
interface PickerAPI {
  PickerBuilder: new () => Builder
  DocsView: new () => { setFileIds(id: string): unknown; setIncludeFolders(include: boolean): unknown }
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

export async function pickFile(token: string, signal: AbortSignal, linkedId?: string) {
  const { VITE_DRIVE_KEY: key, VITE_DRIVE_PROJECT: project } = import.meta.env
  if (!key || !project) throw new DriveError('Google Picker is not configured on this site.')
  await preparePicker()
  signal.throwIfAborted()
  const api = host.google!.picker!
  return new Promise<DriveReference | undefined>((resolve, reject) => {
    function close() {
      signal.removeEventListener('abort', abort)
      picker.dispose()
    }
    function abort() {
      close()
      reject(signal.reason)
    }
    const builder = new api.PickerBuilder().setOAuthToken(token).setDeveloperKey(key).setAppId(project)
    if (linkedId) builder.addView(new api.DocsView().setFileIds(linkedId))
    else builder.addView(new api.DocsView().setIncludeFolders(true))
    const picker = builder.setCallback(data => {
      if (signal.aborted || data.action === 'loaded') return
      close()
      if (data.action === 'cancel') return resolve(undefined)
      const file = data.docs?.[0]
      if (data.action !== 'picked' || !file?.id || (linkedId && linkedId !== file.id)) {
        return reject(new DriveError('Selection failed. Choose the linked file and retry.'))
      }
      resolve({ id: file.id, resourceKey: file.resourceKey })
    }).build()
    signal.addEventListener('abort', abort, { once: true })
    picker.setVisible(true)
  })
}
