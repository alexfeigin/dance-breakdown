import { afterEach, expect, it, vi } from 'vitest'
import { pickFiles, pickFolder } from '../googlePicker'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function open(linked?: string[]) {
  vi.stubEnv('VITE_DRIVE_KEY', 'test')
  vi.stubEnv('VITE_DRIVE_PROJECT', 'test')
  const dispose = vi.fn()
  const controller = new AbortController()
  const setFileIds = vi.fn()
  const enableFeature = vi.fn()
  let respond!: (response: object) => void
  class PickerBuilder {
    setOAuthToken() { return this }
    setDeveloperKey() { return this }
    setAppId() { return this }
    addView() { return this }
    enableFeature(feature: string) { enableFeature(feature); return this }
    setCallback(fn: typeof respond) { respond = fn; return this }
    build() { return { setVisible: vi.fn(), dispose } }
  }
  class DocsView {
    setFileIds(ids: string) { setFileIds(ids); return this }
    setIncludeFolders() { return this }
  }
  vi.stubGlobal('google', { picker: { PickerBuilder, DocsView, Feature: { MULTISELECT_ENABLED: 'multiple' } } })
  const selection = pickFiles('test', controller.signal, linked)
  await Promise.resolve()
  return { selection, respond, dispose, controller, setFileIds, enableFeature }
}

it('returns only the selected identity and key, and refuses the wrong linked video', async () => {
  const general = await open()
  general.respond({ action: 'loaded' })
  general.respond({ action: 'picked', docs: [{ id: 'external', resourceKey: 'key', name: 'Shared' }] })
  expect(await general.selection).toEqual([{ id: 'external', resourceKey: 'key' }])
  expect(general.dispose).toHaveBeenCalledOnce()
  const linked = await open(['linked'])
  linked.respond({ action: 'picked', docs: [{ id: 'other' }] })
  await expect(linked.selection).rejects.toThrow('linked file')
})

it('dismisses Picker on cancellation or grant expiry and ignores a late selection', async () => {
  const cancelled = await open()
  cancelled.respond({ action: 'cancel' })
  expect(await cancelled.selection).toEqual([])
  const expired = await open()
  expired.controller.abort()
  expect(expired.dispose).toHaveBeenCalledOnce()
  expired.respond({ action: 'picked', docs: [{ id: 'external' }] })
  await expect(expired.selection).rejects.toMatchObject({ name: 'AbortError' })
})

it('offers linked files in one window and accepts any of them, but nothing else', async () => {
  const both = await open(['doc', 'clip'])
  expect(both.setFileIds).toHaveBeenCalledExactlyOnceWith('doc,clip')
  expect(both.enableFeature).toHaveBeenCalledExactlyOnceWith('multiple')
  both.respond({ action: 'picked', docs: [{ id: 'clip', resourceKey: 'key' }, { id: 'doc' }] })
  expect(await both.selection).toEqual([{ id: 'clip', resourceKey: 'key' }, { id: 'doc' }])
  const one = await open(['doc', 'clip'])
  one.respond({ action: 'picked', docs: [{ id: 'doc' }] })
  expect(await one.selection).toEqual([{ id: 'doc' }])
  const extra = await open(['doc', 'clip'])
  extra.respond({ action: 'picked', docs: [{ id: 'doc' }, { id: 'other' }] })
  await expect(extra.selection).rejects.toThrow('linked file')
  const single = await open(['doc'])
  expect(single.enableFeature).not.toHaveBeenCalled()
  single.respond({ action: 'cancel' })
})

it('offers only folders directly inside the given one', async () => {
  const calls: Record<string, unknown> = {}
  let respond!: (response: object) => void
  class PickerBuilder {
    setOAuthToken() { return this }
    setDeveloperKey() { return this }
    setAppId() { return this }
    addView() { return this }
    setCallback(fn: typeof respond) { respond = fn; return this }
    build() { return { setVisible: vi.fn(), dispose: vi.fn() } }
  }
  class DocsView {
    setIncludeFolders(value: boolean) { calls.include = value; return this }
    setSelectFolderEnabled(value: boolean) { calls.select = value; return this }
    setMimeTypes(value: string) { calls.types = value; return this }
    setParent(value: string) { calls.parent = value; return this }
  }
  vi.stubEnv('VITE_DRIVE_KEY', 'test')
  vi.stubEnv('VITE_DRIVE_PROJECT', 'test')
  vi.stubGlobal('google', { picker: { PickerBuilder, DocsView, Feature: {} } })
  const { signal } = new AbortController()
  const chosen = pickFolder('test', signal, 'breakdowns')
  await Promise.resolve()
  respond({ action: 'picked', docs: [{ id: 'lessons' }] })
  expect(await chosen).toMatchObject({ id: 'lessons' })
  expect(calls).toEqual({ include: true, select: true, types: 'application/vnd.google-apps.folder', parent: 'breakdowns' })
  const cancelled = pickFolder('test', signal, 'breakdowns')
  await Promise.resolve()
  respond({ action: 'cancel' })
  expect(await cancelled).toBeUndefined()
})
