import { folderType, type Drive, type DriveFile, type FileChange, type Permission, type PermissionChange, type Upload, type Progress } from '../drive/drive'
import { AlreadyCreated, DriveError, FileUnavailable, MissingFile, TrashedFile } from '../drive/driveErrors'
import type { DriveReference } from '../breakdown/types'

export class FakeDrive implements Drive {
  files: DriveFile[] = []
  writable = true
  incompleteSearch = false
  listError?: DriveError
  getErrors = new Map<string, DriveError>()
  private nextId = 0
  constructor(readonly permissionId: string, readonly pageSize = 1) {}

  async account(): ReturnType<Drive['account']> {
    return { permissionId: this.permissionId }
  }

  async list(parent: string, pageToken = '0', attempt?: AbortSignal): ReturnType<Drive['list']> {
    attempt?.throwIfAborted()
    if (this.listError) throw this.listError
    return this.page(this.files.filter(file => file.parents?.includes(parent)), pageToken, this.incompleteSearch)
  }

  /** Files that Drive's shared list leaves out for now, although they open by ID. */
  unlisted = new Set<string>()
  sharedListError?: DriveError
  sharedListIncomplete = false

  async listShared(pageToken = '0', attempt?: AbortSignal): ReturnType<Drive['listShared']> {
    attempt?.throwIfAborted()
    if (this.sharedListError) throw this.sharedListError
    const shared = this.files.filter(file => file.ownedByMe === false && file.mimeType !== folderType && !this.unlisted.has(file.id))
    return this.page(shared, pageToken, this.sharedListIncomplete)
  }

  /** When this account viewed each file. Kept here because tests share file objects between accounts. */
  views = new Map<string, string>()

  async view(ref: DriveReference, time: string, signal: AbortSignal) {
    signal.throwIfAborted()
    await this.live(ref)
    this.views.set(ref.id, time)
  }

  withView(file: DriveFile): DriveFile {
    return this.views.has(file.id) ? { ...file, viewedByMeTime: this.views.get(file.id) } : file
  }

  async listViewed(pageToken = '0', attempt?: AbortSignal): ReturnType<Drive['listViewed']> {
    attempt?.throwIfAborted()
    const files = this.files.filter(file => file.mimeType !== folderType && !file.mimeType.startsWith('video/'))
      .map(file => this.withView(file))
      .sort((a, b) => (b.viewedByMeTime ?? '').localeCompare(a.viewedByMeTime ?? ''))
    return this.page(files, pageToken, false)
  }

  private page(files: DriveFile[], pageToken: string, incompleteSearch: boolean) {
    return this.pageOf(files.filter(file => !(this.late(file) ?? this.inTrash(file))), pageToken, incompleteSearch)
  }

  private pageOf(items: DriveFile[], pageToken: string, incompleteSearch: boolean) {
    const start = Number(pageToken)
    const end = start + this.pageSize
    return { incompleteSearch, files: items.slice(start, end), nextPageToken: end < items.length ? String(end) : undefined }
  }

  /** The trashed file or folder that has this one in the trash. `trashed` on a stored file means it was put there itself. */
  private inTrash(file?: DriveFile): DriveFile | undefined {
    return !file || file.trashed ? file : this.inTrash(this.files.find(item => file.parents?.includes(item.id)))
  }

  /** How long listings, and what a file says about a folder around it, miss that something was trashed or restored. Drive took over a second. */
  lag = 0
  private before = new Map<string, { trashed: boolean; until: number }>()
  private late({ id }: DriveFile) {
    const before = this.before.get(id)
    return before && Date.now() < before.until ? before.trashed : undefined
  }
  /** The file that was trashed or restored says so at once. */
  private changedItself = new Set<string>()
  private remember(file: DriveFile) {
    this.changedItself.add(file.id)
    for (const item of [file, ...this.inside(file)]) this.before.set(item.id, { trashed: !!this.inTrash(item), until: Date.now() + this.lag })
  }

  private inside(folder: DriveFile): DriveFile[] {
    return this.files.filter(file => file.parents?.includes(folder.id)).flatMap(file => [file, ...this.inside(file)])
  }

  /** What this account put in the trash itself, as the real adapter answers. */
  async listTrashed(pageToken = '0', attempt?: AbortSignal): ReturnType<Drive['listTrashed']> {
    attempt?.throwIfAborted()
    const page = this.trashPage(pageToken)
    return { ...page, files: page.files.filter(file => file.explicitlyTrashed) }
  }

  /** Drive's own answer also has everything inside a trashed folder. */
  trashPage(pageToken = '0') {
    if (this.listError) throw this.listError
    const files = this.files.filter(file => this.inTrash(file)).map(file => ({ ...file, trashed: true, explicitlyTrashed: !!file.trashed }))
    return this.pageOf(files, pageToken, false)
  }

  async deleteForever(ref: DriveReference, signal: AbortSignal) {
    signal.throwIfAborted()
    const file = this.files.find(item => item.id === ref.id)
    if (!file) throw new MissingFile('Missing')
    if (!this.writable || !file.capabilities?.canDelete) throw new DriveError('Denied')
    const gone = [file, ...this.inside(file)]
    this.files = this.files.filter(item => !gone.includes(item))
  }

  async get(id: string) {
    const error = this.getErrors.get(id)
    if (error) throw error
    const file = this.files.find(item => item.id === id)
    if (!file) throw new FileUnavailable('Unavailable')
    return file.trashed || (this.changedItself.has(id) ? this.inTrash(file) : this.late(file) ?? this.inTrash(file)) ? { ...file, trashed: true, explicitlyTrashed: !!file.trashed } : file
  }

  async createFolder(parent: string, name: string, _?: AbortSignal, id?: string): Promise<DriveFile> {
    if (!this.writable) throw new DriveError('Permission denied')
    if (this.files.some(file => file.id === id)) throw new AlreadyCreated('Already exists')
    return this.seedFolder(parent, name, true, id)
  }

  contents = new Map<string, Blob>()

  async update(ref: DriveFile, change: FileChange, signal: AbortSignal) {
    signal.throwIfAborted()
    if ('trashed' in change && !change.trashed) return this.untrash(ref.id, change)
    const file = await this.live(ref)
    if (!this.writable) throw new DriveError('Denied')
    if ('trashed' in change) {
      if (!file.capabilities?.canTrash) throw new DriveError('Denied')
      this.remember(file)
      file.trashed = true
      file.appProperties = { deletedAt: new Date().toISOString() }
    } else this.move(file, change)
    return file
  }

  private move(file: DriveFile, change: { addParents?: string; removeParents?: string }) {
    if (!change.addParents) return
    if (change.removeParents && !file.parents?.includes(change.removeParents)) throw new DriveError('Moved')
    file.parents = [change.addParents]
  }

  /** What Drive did in the live checks: a file whose folder is still in the trash lands outside the library, and a folder brings back everything in it. */
  private untrash(id: string, change: object) {
    const file = this.files.find(item => item.id === id)
    if (!file) throw new MissingFile('Missing')
    if (!this.writable || !file.capabilities?.canUntrash) throw new DriveError('Denied')
    this.remember(file)
    delete file.trashed
    delete file.appProperties
    this.move(file, change)
    if (this.inTrash(file)) file.parents = ['root']
    for (const item of this.inside(file)) delete item.trashed
    return file
  }

  grants = new Map<string, Permission[]>()
  deniedShares = new Set<string>()

  async permissions(ref: DriveReference) {
    return structuredClone(this.grants.get(ref.id) ?? [])
  }

  async changePermission(ref: DriveReference, change: PermissionChange, signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.deniedShares.has(ref.id)) throw new DriveError('Denied')
    const grants = structuredClone(this.grants.get(ref.id) ?? [])
    const created = 'create' in change ? await this.reserve() : undefined
    if ('create' in change) grants.push({ ...change.create, id: created! })
    else if (change.role) grants.find(p => p.id === change.id)!.role = change.role
    else grants.splice(grants.findIndex(p => p.id === change.id), 1)
    this.grants.set(ref.id, grants)
    return created
  }

  // Bound, so objects derived from this one never hand out the same ID.
  reserve = async () => this.permissionId + '-' + this.nextId++

  async metadata(ref: DriveReference) {
    // An answer doesn't change when the file does later.
    return { ...this.withView(await this.live(ref)) }
  }

  /** The stored file itself, for changes. */
  private async live(ref: DriveReference) {
    const file = await this.get(ref.id).catch(error => {
      if (error instanceof FileUnavailable) throw new MissingFile('Missing')
      throw error
    })
    if (file.trashed) throw new TrashedFile('Trashed')
    if (file.resourceKey !== ref.resourceKey) throw new DriveError('Unavailable')
    return file
  }

  async media(ref: DriveReference, signal: AbortSignal) {
    return (await this.download(ref, signal)).stream()
  }

  async download(ref: DriveReference, signal: AbortSignal, report?: Progress) {
    signal.throwIfAborted()
    const file = await this.metadata(ref)
    const data = this.contents.get(file.id)
    if (!file.capabilities?.canDownload || !data) throw new DriveError('Denied')
    report?.(data.size)
    return data
  }

  async upload({ id, data, create, rename, resourceKey, beforeSend }: Upload, signal: AbortSignal, report?: Progress) {
    await beforeSend?.()
    signal.throwIfAborted()
    if (!this.writable) throw new DriveError('Quota exceeded')
    if (create && this.contents.has(id)) throw new AlreadyCreated('Already exists')
    const file: DriveFile = create ? {
      id, name: create.name, parents: [create.parent], mimeType: data.type, ownedByMe: true,
      shared: !!this.files.find(folder => folder.id === create.parent)?.shared,
      capabilities: { canCopy: true, canDownload: true, canEdit: true, canShare: true, canTrash: true, canUntrash: true, canDelete: true },
    } : await this.live({ id, resourceKey })
    if (!file.capabilities?.canEdit) throw new DriveError('Denied')
    const hash = await crypto.subtle.digest('SHA-256', await data.arrayBuffer())
    file.sha256Checksum = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    file.size = String(data.size)
    if (rename) file.name = rename
    if (create) this.files.push(file)
    this.contents.set(id, data)
    report?.(data.size)
    return file
  }

  async copy(source: DriveReference, { id, parent, name }: { id: string; parent: string; name: string }, signal: AbortSignal) {
    signal.throwIfAborted()
    const file = await this.metadata(source)
    const data = this.contents.get(file.id)
    if (!file.capabilities?.canCopy || !data) throw new DriveError('Denied')
    return this.upload({ id, create: { parent, name }, data }, signal)
  }

  seedFolder(parent: string, name: string, ownedByMe: boolean, id = this.permissionId + '-' + this.nextId++): DriveFile {
    const file = {
      id, parents: [parent], name, ownedByMe, shared: false, capabilities: { canAddChildren: ownedByMe, canTrash: ownedByMe, canUntrash: ownedByMe, canDelete: ownedByMe }, mimeType: folderType,
    }
    this.files.push(file)
    return file
  }
}
