import type { LibraryEntry, Pattern, Breakdown, VideoRef } from './types'
import { validPath, type LocalFolder } from './folders'
import { newId } from './ids'
import { makePattern, makeBreakdown } from './seed'
import { canonicalYouTubeUrl, parseYouTube } from './youtube'
import { slugify } from './slug'

export const SCHEMA_VERSION = 1

export interface BackupFile {
  /** The app's original id, kept so every backup ever exported still imports. */
  app: 'wcs-sequence-planner'
  schemaVersion: number
  /** 'plan' and `plans` are the old name for a breakdown, kept so the file format stays the same. */
  kind: 'backup' | 'plan'
  exportedAt: string
  plans: Breakdown[]
  library?: LibraryEntry[]
  /** The folders of Local Breakdowns, with the empty ones. Each Breakdown also names its own. */
  folders?: string[][]
}

export function exportBackup(breakdowns: Breakdown[], library: LibraryEntry[], folders: LocalFolder[]): BackupFile {
  return {
    app: 'wcs-sequence-planner',
    schemaVersion: SCHEMA_VERSION,
    kind: 'backup',
    exportedAt: new Date().toISOString(),
    plans: breakdowns,
    library,
    folders: folders.map(folder => folder.path),
  }
}

/** A Breakdown without the folder it has in this browser. */
export function withoutFolder({ folder: _, ...breakdown }: Breakdown): Breakdown {
  return breakdown
}

export function exportBreakdown(breakdown: Breakdown): BackupFile {
  return {
    app: 'wcs-sequence-planner',
    schemaVersion: SCHEMA_VERSION,
    kind: 'plan',
    exportedAt: new Date().toISOString(),
    plans: [withoutFolder(breakdown)],
  }
}

export interface ImportResult {
  breakdowns: Breakdown[]
  library: LibraryEntry[]
  folders: string[][]
}

const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback)
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function toPattern(raw: unknown): Pattern | null {
  if (!isObject(raw)) return null
  if (typeof raw.title !== 'string') return null
  const ts = raw.timestamp
  return makePattern({
    title: raw.title,
    notes: str(raw.notes),
    leaders: str(raw.leaders),
    followers: str(raw.followers),
    timestamp: typeof ts === 'number' && Number.isFinite(ts) && ts >= 0 ? ts : null,
  })
}

function toVideo(raw: unknown): VideoRef | null {
  if (!isObject(raw)) return null
  if (raw.kind === 'youtube' && typeof raw.url === 'string') {
    const parsed = parseYouTube(raw.url)
    return parsed ? { kind: 'youtube', url: canonicalYouTubeUrl(parsed), videoId: parsed.videoId } : null
  }
  if (raw.kind === 'local' && typeof raw.fileName === 'string') return { kind: 'local', fileName: raw.fileName }
  return null
}

/** A plausible tempo, or null. */
export function normalizeBpm(value: unknown): number | null {
  const n = typeof value === 'string' ? Number.parseFloat(value) : value
  return typeof n === 'number' && Number.isFinite(n) && n >= 20 && n <= 300 ? Math.round(n) : null
}

/** A damaged path means the top level. It never costs the Breakdown. */
const toPath = (raw: unknown) => validPath(raw) ? raw.map(name => name.trim()) : []

function toBreakdown(raw: unknown): Breakdown | null {
  if (!isObject(raw) || !Array.isArray(raw.patterns)) return null
  const patterns = raw.patterns.map(toPattern)
  if (patterns.some(p => p === null)) return null
  const breakdown = makeBreakdown({
    slug: slugify(str(raw.slug)) || null,
    folder: toPath(raw.folder),
    title: str(raw.title, 'Imported breakdown'),
    description: str(raw.description),
    song: str(raw.song),
    bpm: normalizeBpm(raw.bpm),
    video: toVideo(raw.video),
    patterns: patterns as Pattern[],
  })
  if (typeof raw.createdAt === 'number') breakdown.createdAt = raw.createdAt
  return breakdown
}

function toLibraryEntry(raw: unknown): LibraryEntry | null {
  if (!isObject(raw) || typeof raw.name !== 'string' || !raw.name.trim()) return null
  return { id: newId(), name: raw.name }
}

/**
 * Validate and normalise an imported JSON value. Accepts this app's backup /
 * breakdown files and the original mockup's bare array of
 * {title, notes, leaders, followers}. Everything gets fresh ids.
 */
export function parseImport(data: unknown): ImportResult {
  if (Array.isArray(data)) {
    const patterns = data.map(toPattern)
    if (!data.length || patterns.some(p => p === null)) throw new Error('This file is not a recognised breakdown.')
    return {
      breakdowns: [makeBreakdown({ title: 'Imported breakdown', patterns: patterns as Pattern[] })],
      library: [],
      folders: [],
    }
  }
  if (!isObject(data) || data.app !== 'wcs-sequence-planner') throw new Error('This file is not a Dance Breakdown export.')
  if (typeof data.schemaVersion !== 'number' || data.schemaVersion > SCHEMA_VERSION) {
    throw new Error('This file was made by a newer version of the app.')
  }
  const rawBreakdowns = Array.isArray(data.plans) ? data.plans : []
  const breakdowns = rawBreakdowns.map(toBreakdown)
  if (breakdowns.some(p => p === null)) throw new Error('One of the breakdowns in this file is damaged.')
  const library = (Array.isArray(data.library) ? data.library : [])
    .map(toLibraryEntry)
    .filter((e): e is LibraryEntry => e !== null)
  const folders = (Array.isArray(data.folders) ? data.folders : []).map(toPath).filter(path => path.length)
  return { breakdowns: breakdowns as Breakdown[], library, folders }
}
