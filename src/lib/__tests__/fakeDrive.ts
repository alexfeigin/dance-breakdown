import { DriveError, FolderUnavailable, folderType, type Drive, type DriveFile } from '../drive'

export class FakeDrive implements Drive {
  files: DriveFile[] = []
  writable = true
  incompleteSearch = false
  listError?: DriveError
  getErrors = new Map<string, DriveError>()
  private nextId = 0
  constructor(readonly permissionId: string, readonly pageSize = 1) {}

  async account() {
    return { permissionId: this.permissionId }
  }

  async list(parent: string, pageToken = '0') {
    if (this.listError) throw this.listError
    const items = this.files.filter(file => !file.trashed && file.parents?.includes(parent))
    const start = Number(pageToken)
    const end = start + this.pageSize
    return { incompleteSearch: this.incompleteSearch, files: items.slice(start, end), nextPageToken: end < items.length ? String(end) : undefined }
  }

  async get(id: string) {
    const error = this.getErrors.get(id)
    if (error) throw error
    const file = this.files.find(item => item.id === id)
    if (!file) throw new FolderUnavailable('Unavailable')
    return file
  }

  async createFolder(parent: string, name: string): Promise<DriveFile> {
    if (!this.writable) throw new DriveError('Permission denied')
    return this.seedFolder(parent, name, true)
  }

  seedFolder(parent: string, name: string, ownedByMe: boolean): DriveFile {
    const file = {
      id: this.permissionId + '-' + this.nextId++, parents: [parent], name, ownedByMe, mimeType: folderType,
    }
    this.files.push(file)
    return file
  }
}
