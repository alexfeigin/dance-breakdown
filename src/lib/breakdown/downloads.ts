import { downloadText } from '../browser'
import { fileSlug, formatBreakdown } from './markdown'
import { exportBreakdown, type BackupFile } from './transfer'
import type { ReadonlyBreakdown } from './types'

const downloadJson = (name: string, data: BackupFile) => downloadText(name + '.json', JSON.stringify(data, null, 2), 'application/json')

/** The one **Export**, for the editor and every tile. */
export const downloadBreakdown = (breakdown: ReadonlyBreakdown) => downloadJson(fileSlug(breakdown.title), exportBreakdown(breakdown))
export const downloadBackup = (name: string, backup: BackupFile) => downloadJson(name, backup)
export const downloadMarkdown = (breakdown: ReadonlyBreakdown) =>
  downloadText(fileSlug(breakdown.title) + '.md', formatBreakdown(breakdown), 'text/markdown')
