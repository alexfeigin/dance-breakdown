/*
 * Folders for Local Breakdowns. A folder is a list of names from the top level
 * down, never one string, so a name may contain a slash.
 */
export type FolderPath = readonly string[]

/** Keeps a folder that no Breakdown is in. Every folder has one, so it stays when its last Breakdown leaves. */
export interface LocalFolder { id: string; path: string[] }

const plainName = (name: string) => name.trim().normalize('NFC').toLowerCase()
/** Capitals and surrounding spaces don't make a different folder, here and in Drive. */
export const sameName = (a: string, b: string) => plainName(a) === plainName(b)
export const isInside = (path: FolderPath, folder: FolderPath) =>
  path.length >= folder.length && folder.every((name, i) => sameName(name, path[i]))
export const samePath = (a: FolderPath, b: FolderPath) => a.length === b.length && isInside(a, b)

export const validPath = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(name => typeof name === 'string' && !!name.trim())
/** For reading only. Code must never split it again. */
export const pathLabel = (path: FolderPath) => path.join(' / ')

/** The same path, with each folder that exists already spelled the way it is. */
export function spelled(path: FolderPath, known: Iterable<FolderPath>): string[] {
  const paths = [...known]
  const result: string[] = []
  for (const name of path) {
    const next = [...result, name.trim()]
    result.push(paths.find(item => isInside(item, next))?.[result.length] ?? next.at(-1)!)
  }
  return result
}

/** The folders directly inside `parent`, by name. */
export function childFolders(parent: FolderPath, known: Iterable<FolderPath>): string[][] {
  const result: string[][] = []
  for (const path of known) {
    if (path.length <= parent.length || !isInside(path, parent)) continue
    const child = [...parent, path[parent.length]]
    if (!result.some(item => samePath(item, child))) result.push(child)
  }
  return result.sort((a, b) => a.at(-1)!.localeCompare(b.at(-1)!))
}

/** `path` as far as its folders exist. */
export function existingPart(path: FolderPath, known: Iterable<FolderPath>): string[] {
  const paths = [...known]
  let length = path.length
  while (length && !paths.some(item => isInside(item, path.slice(0, length)))) length--
  return spelled(path.slice(0, length), paths)
}
