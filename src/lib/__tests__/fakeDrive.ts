import { DriveError, folderType, type Drive, type DriveFile } from '../drive'

export class FakeDrive implements Drive {
  files: DriveFile[] = []
  writable = true
  constructor(readonly permissionId: string, readonly pageSize = 1) {}

  async account() {
    return { permissionId: this.permissionId }
  }

  async list(parent: string, pageToken = '0') {
    const items = this.files.filter(file => !file.trashed && file.parents?.includes(parent))
    const start = Number(pageToken)
    const end = start + this.pageSize
    return { files: items.slice(start, end), nextPageToken: end < items.length ? String(end) : undefined }
  }

  async get(id: string) {
    const file = this.files.find(item => item.id === id)
    if (!file) throw new DriveError('Unavailable')
    return file
  }

  async createFolder(parent: string, name: string) {
    if (!this.writable) throw new DriveError('Permission denied')
    const file = {
      id: this.permissionId + '-' + this.files.length, parents: [parent], name, ownedByMe: true, mimeType: folderType,
    }
    this.files.push(file)
    return file
  }
}
