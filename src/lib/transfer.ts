import type { LibraryEntry, Pattern, Plan, VideoRef } from './types'
import { newId } from './ids'
import { makePattern, makePlan } from './seed'
import { canonicalYouTubeUrl, parseYouTube } from './youtube'
import { slugify } from './slug'

export const SCHEMA_VERSION = 1

export interface BackupFile {
  /** The app's original id, kept so every backup ever exported still imports. */
  app: 'wcs-sequence-planner'
  schemaVersion: number
  kind: 'backup' | 'plan'
  exportedAt: string
  plans: Plan[]
  library?: LibraryEntry[]
}

export function exportBackup(plans: Plan[], library: LibraryEntry[]): BackupFile {
  return {
    app: 'wcs-sequence-planner',
    schemaVersion: SCHEMA_VERSION,
    kind: 'backup',
    exportedAt: new Date().toISOString(),
    plans,
    library,
  }
}

export function exportPlan(plan: Plan): BackupFile {
  return {
    app: 'wcs-sequence-planner',
    schemaVersion: SCHEMA_VERSION,
    kind: 'plan',
    exportedAt: new Date().toISOString(),
    plans: [plan],
  }
}

export interface ImportResult {
  plans: Plan[]
  library: LibraryEntry[]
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

function toPlan(raw: unknown): Plan | null {
  if (!isObject(raw) || !Array.isArray(raw.patterns)) return null
  const patterns = raw.patterns.map(toPattern)
  if (patterns.some(p => p === null)) return null
  const plan = makePlan({
    slug: slugify(str(raw.slug)) || null,
    title: str(raw.title, 'Imported breakdown'),
    description: str(raw.description),
    song: str(raw.song),
    bpm: normalizeBpm(raw.bpm),
    video: toVideo(raw.video),
    patterns: patterns as Pattern[],
  })
  if (typeof raw.createdAt === 'number') plan.createdAt = raw.createdAt
  return plan
}

function toLibraryEntry(raw: unknown): LibraryEntry | null {
  if (!isObject(raw) || typeof raw.name !== 'string' || !raw.name.trim()) return null
  return { id: newId(), name: raw.name }
}

/**
 * Validate and normalise an imported JSON value. Accepts this app's backup /
 * plan files and the original mockup's bare array of
 * {title, notes, leaders, followers}. Everything gets fresh ids.
 */
export function parseImport(data: unknown): ImportResult {
  if (Array.isArray(data)) {
    const patterns = data.map(toPattern)
    if (!data.length || patterns.some(p => p === null)) throw new Error('This file is not a recognised breakdown.')
    return {
      plans: [makePlan({ title: 'Imported breakdown', patterns: patterns as Pattern[] })],
      library: [],
    }
  }
  if (!isObject(data) || data.app !== 'wcs-sequence-planner') throw new Error('This file is not a Dance Breakdown export.')
  if (typeof data.schemaVersion !== 'number' || data.schemaVersion > SCHEMA_VERSION) {
    throw new Error('This file was made by a newer version of the app.')
  }
  const rawPlans = Array.isArray(data.plans) ? data.plans : []
  const plans = rawPlans.map(toPlan)
  if (plans.some(p => p === null)) throw new Error('One of the breakdowns in this file is damaged.')
  const library = (Array.isArray(data.library) ? data.library : [])
    .map(toLibraryEntry)
    .filter((e): e is LibraryEntry => e !== null)
  return { plans: plans as Plan[], library }
}
