import { computed, ref, shallowRef, watch } from 'vue'
import type { DriveFile } from '../lib/drive'
import { driveDraft } from '../lib/driveDraft'
import { AccessLost } from '../lib/driveResponse'
import { EditingDenied, openDocument, saveEdits } from '../lib/driveDocuments'
import { UserFacingError } from '../lib/userFacingError'
import type { Breakdown } from '../lib/types'
import type { Workspace } from './drive'

type Snapshot = { file: DriveFile; plan: Breakdown }
type Target = Pick<Workspace, 'drive' | 'account' | 'signal' | 'documents'>

export function useDriveSync(onRemoteChange: (before: Breakdown, after: Breakdown) => void) {
  const plan = ref<Breakdown>()
  const file = shallowRef<DriveFile>()
  const editable = computed(() => !!file.value?.capabilities?.canEdit && !!draft)
  const owner = ref('')
  const dirty = ref(false)
  const saving = ref(false)
  const durable = ref(false)
  const warning = ref('')
  const failure = ref('')
  const refreshError = ref('')
  let draft: ReturnType<typeof driveDraft> | undefined
  let session: { target: Target; signal: AbortSignal } | undefined
  let confirmed: Snapshot | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading: symbol | undefined
  let revision = 0
  let retryRequested = false

  function stop() {
    clearTimeout(timer)
    reading = undefined
    session = undefined
    retryRequested = false
    file.value = undefined
    saving.value = false
    failure.value = refreshError.value = ''
    if (!dirty.value) {
      plan.value = undefined
      owner.value = warning.value = ''
      draft = undefined
    }
  }

  function persist(next?: Breakdown) {
    try {
      if (!draft?.replace(next)) {
        warning.value = 'Another tab changed this draft. Check that tab before leaving.'
        return false
      }
      warning.value = ''
      return true
    } catch {
      warning.value = next ? 'Draft storage failed. Keep this tab open and retry saving.'
        : 'Saved, but the browser could not remove the draft. Check Drive before reopening.'
      return false
    }
  }

  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(save, 700)
  }

  // Replacing the whole model is hydration. Only in-place changes are edits.
  const model = () => [plan.value, JSON.stringify({ ...plan.value, updatedAt: 0 })] as const
  watch(model, ([next, content], [before, previous]) => {
    if (!next || next !== before || content === previous || !session || !editable.value) return
    next.updatedAt = Date.now()
    revision++
    dirty.value = true
    durable.value = persist(next)
    schedule()
  })

  function accept(snapshot: Snapshot) {
    confirmed = snapshot
    file.value = snapshot.file
    plan.value = structuredClone(snapshot.plan)
  }

  function start(target: Target, signal: AbortSignal, remote: Snapshot) {
    const account = target.account.permissionId
    if (dirty.value && (owner.value !== account || confirmed?.file.id !== remote.file.id)) return
    session = { target, signal }
    owner.value = account
    confirmed = remote
    if (!dirty.value) {
      try {
        draft = driveDraft(account, remote.file.id)
        if (draft.plan) {
          plan.value = draft.plan
          dirty.value = durable.value = true
        }
      } catch {
        warning.value = 'Cannot read the browser draft. Check browser storage and reopen to edit.'
      }
    }
    file.value = remote.file
    if (!dirty.value || JSON.stringify(plan.value) === JSON.stringify(remote.plan)) {
      if (dirty.value) persist()
      dirty.value = false
      accept(remote)
    } else if (editable.value) schedule()
  }

  function restrict(cause: unknown) {
    if (cause instanceof AccessLost) {
      if (file.value) session?.target.documents.forget(file.value.id)
      stop()
    } else if (cause instanceof EditingDenied && file.value) {
      file.value = { ...file.value, capabilities: { ...file.value.capabilities, canEdit: false } }
    }
  }

  function reconnect() {
    if (saving.value) retryRequested = true
    else if (dirty.value && editable.value) void save()
    else void refresh()
  }

  async function save() {
    const active = session
    const ref = file.value
    if (!active || active.signal.aborted || !ref || !editable.value || !dirty.value || saving.value) return
    clearTimeout(timer)
    reading = undefined
    const sent = revision
    const snapshot: Breakdown = JSON.parse(JSON.stringify(plan.value))
    saving.value = true
    failure.value = ''
    try {
      if (draft && !draft.current()) {
        durable.value = false
        throw new UserFacingError('Draft changed in another tab. Check that tab before retrying.')
      }
      const result = await saveEdits(active.target.drive, ref, snapshot, active.signal)
      if (session !== active || active.signal.aborted) return
      active.target.documents.remember(result, snapshot)
      confirmed = { file: result, plan: snapshot }
      file.value = result
      refreshError.value = ''
      if (sent === revision) {
        dirty.value = false
        persist()
      }
    } catch (cause) {
      if (session !== active || active.signal.aborted) return
      restrict(cause)
      failure.value = cause instanceof UserFacingError ? cause.message : 'Save unconfirmed. Check your connection and retry.'
    } finally {
      if (session === active) {
        saving.value = false
        if (dirty.value && (sent !== revision || retryRequested)) schedule()
        retryRequested = false
      }
    }
  }

  function invalidateRead() {
    reading = undefined
  }

  async function refresh() {
    const active = session
    const ref = file.value
    if (!active || active.signal.aborted || !ref || reading || saving.value) return
    const request = reading = Symbol()
    try {
      const remote = await openDocument(active.target.drive, ref, active.signal, confirmed)
      if (reading !== request || active.signal.aborted) return
      const regained = !editable.value && remote.file.capabilities?.canEdit
      file.value = remote.file
      refreshError.value = ''
      // A lost response can be confirmed by reading the exact revision back.
      if (dirty.value && JSON.stringify(remote.plan) === JSON.stringify(plan.value)) {
        clearTimeout(timer)
        dirty.value = false
        failure.value = ''
        persist()
      }
      if (remote.plan !== confirmed?.plan) {
        active.target.documents.remember(remote.file, remote.plan)
        if (!dirty.value && JSON.stringify(remote.plan) !== JSON.stringify(plan.value)) {
          const before = plan.value
          accept(remote)
          if (before) onRemoteChange(before, remote.plan)
        }
      }
      confirmed = remote
      if (regained && dirty.value) schedule()
    } catch (cause) {
      if (reading !== request || active.signal.aborted) return
      restrict(cause)
      refreshError.value = cause instanceof UserFacingError ? cause.message : 'Updates unavailable. Check your connection.'
    } finally {
      if (reading === request) invalidateRead()
    }
  }

  return { plan, file, editable, owner, dirty, durable, saving, failure, warning, refreshError,
    start, stop, accept, save, refresh, reconnect, invalidateRead }
}
