import { childFolders, existingPart, isInside, samePath, spelled, type FolderPath } from '../lib/breakdown/folders'
import type { Breakdown } from '../lib/breakdown/types'
import { newId } from '../lib/ids'
import { UserFacingError } from '../lib/userFacingError'
import { state } from './localState'

/* ---------- folders ---------- */

/** Every folder in use. A new path can come from a Breakdown alone. Storage adds the folder's own record. */
export const folderPaths = () => [...state.folders.map(folder => folder.path), ...state.breakdowns.flatMap(item => item.folder ? [item.folder] : [])]
export const foldersIn = (parent: FolderPath) => childFolders(parent, folderPaths())
/** `path` as far as its folders exist. Another tab can have moved the rest. */
export const existingFolder = (path: FolderPath) => existingPart(path, folderPaths())

/** Make sure these folders exist, reusing those that do. Returns the path as they are spelled. */
export function ensureFolder(path: FolderPath): string[] {
  const result = spelled(path, folderPaths())
  for (let length = 1; length <= result.length; length++) {
    const part = result.slice(0, length)
    if (!state.folders.some(folder => samePath(folder.path, part))) state.folders.push({ id: newId(), path: part })
  }
  return result
}

const nameTaken = (name: string) => new UserFacingError('There is already a folder named “' + name + '” here.')

export function createFolder(parent: FolderPath, name: string): void {
  const path = [...parent, name.trim()]
  if (samePath(existingFolder(path), path)) throw nameTaken(name.trim())
  ensureFolder(path)
}

/** Put a Breakdown in a folder. Its content and the time it was edited stay as they are. */
export function moveBreakdown(breakdown: Breakdown, to: FolderPath): void {
  if (to.length) breakdown.folder = ensureFolder(to)
  else delete breakdown.folder
}

/** Move a folder with everything in it. Returns its new path. */
export function moveFolder(from: FolderPath, to: FolderPath): string[] {
  const name = from.at(-1)!
  if (isInside(to, from)) throw new UserFacingError('Choose a folder outside “' + name + '”.')
  if (foldersIn(to).some(path => samePath(path, [...to, name]))) throw nameTaken(name)
  const target = [...ensureFolder(to), name]
  const moved = (path: FolderPath) => [...target, ...path.slice(from.length)]
  for (const folder of state.folders) if (isInside(folder.path, from)) folder.path = moved(folder.path)
  for (const item of state.breakdowns) if (item.folder && isInside(item.folder, from)) item.folder = moved(item.folder)
  return target
}
