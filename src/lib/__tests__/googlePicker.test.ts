import { afterEach, expect, it, vi } from 'vitest'
import { pickFile } from '../googlePicker'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function open(linked?: string) {
  vi.stubEnv('VITE_DRIVE_KEY', 'test')
  vi.stubEnv('VITE_DRIVE_PROJECT', 'test')
  const dispose = vi.fn()
  const controller = new AbortController()
  let respond!: (response: object) => void
  class PickerBuilder {
    setOAuthToken() { return this }
    setDeveloperKey() { return this }
    setAppId() { return this }
    addView() { return this }
    setCallback(fn: typeof respond) { respond = fn; return this }
    build() { return { setVisible: vi.fn(), dispose } }
  }
  class DocsView {
    setFileIds() { return this }
    setIncludeFolders() { return this }
  }
  vi.stubGlobal('google', { picker: { PickerBuilder, DocsView } })
  const selection = pickFile('test', controller.signal, linked)
  await Promise.resolve()
  return { selection, respond, dispose, controller }
}

it('returns only the selected identity and key, and refuses the wrong linked recording', async () => {
  const general = await open()
  general.respond({ action: 'loaded' })
  general.respond({ action: 'picked', docs: [{ id: 'external', resourceKey: 'key', name: 'Shared' }] })
  expect(await general.selection).toEqual({ id: 'external', resourceKey: 'key' })
  expect(general.dispose).toHaveBeenCalledOnce()
  const linked = await open('linked')
  linked.respond({ action: 'picked', docs: [{ id: 'other' }] })
  await expect(linked.selection).rejects.toThrow('linked file')
})

it('dismisses Picker on cancellation or grant expiry and ignores a late selection', async () => {
  const cancelled = await open()
  cancelled.respond({ action: 'cancel' })
  expect(await cancelled.selection).toBeUndefined()
  const expired = await open()
  expired.controller.abort()
  expect(expired.dispose).toHaveBeenCalledOnce()
  expired.respond({ action: 'picked', docs: [{ id: 'external' }] })
  await expect(expired.selection).rejects.toMatchObject({ name: 'AbortError' })
})
