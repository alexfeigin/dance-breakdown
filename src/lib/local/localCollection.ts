import { toRaw } from 'vue'
import type { Breakdown } from '../breakdown/types'
import { clone } from '../clone'
import { newId } from '../ids'
import { fingerprint, type Change, type Kind, type StoredRecord } from './localRecords'
import type { Kept } from './pendingSaves'

/** What this tab knows about one stored item. */
interface Track<T> {
  /** The item as last loaded or saved. Undefined until a new item is stored. */
  base?: T
  json?: string
  position: number
  lineage: string[]
  copyId: string
  /** The last version sent. Sending it again keeps its revision. */
  sent?: { json?: string; revision: string }
}

const cuts = (item: object) => JSON.stringify((item as Partial<Breakdown>).patterns?.map(segment => [segment.id, segment.timestamp]))

/** Make `live` equal to `value` in place. Segments keep their objects, so fields and players on screen stay. */
function overwrite(live: object, value: object) {
  const target = live as Record<string, unknown>
  for (const key of Object.keys(target)) if (!(key in value)) delete target[key]
  for (const [key, next] of Object.entries(clone(value))) {
    if (fingerprint(target[key]) === fingerprint(next)) continue
    if (key !== 'patterns') target[key] = next
    else {
      const segments = new Map((target.patterns as Breakdown['patterns']).map(segment => [segment.id, segment]))
      target.patterns = (next as Breakdown['patterns']).map(segment => {
        const existing = segments.get(segment.id)
        if (existing) overwrite(existing, segment)
        return existing ?? segment
      })
    }
  }
}

/** One collection as this tab sees it: what is on screen, and what each item was when last stored. */
export class Collection<T extends { id: string }> {
  private tracks = new Map<string, Track<T>>()
  constructor(readonly kind: Kind<T>) {}

  forget() {
    this.tracks.clear()
  }

  /** Whether the item is exactly as stored. */
  stored(item: T) {
    return this.tracks.get(item.id)?.json === fingerprint(toRaw(item))
  }

  /** Stored, and no other version was sent since that may still land or be recovered. */
  private settled(item: T) {
    return this.stored(item) && this.tracks.get(item.id)!.lineage.length === 1
  }

  unchanged(live: T[]) {
    return live.length === this.tracks.size && live.every(item => this.settled(item))
  }

  private place(live: T[]) {
    const known = live.map(item => this.tracks.get(item.id)?.position)
    for (let start = 0; start < live.length; start++) {
      if (known[start] !== undefined) continue
      let end = start
      while (end < live.length && known[end] === undefined) end++
      const [before, after, count] = [known[start - 1], known[end], end - start]
      for (let i = 0; i < count; i++) {
        known[start + i] = before === undefined ? (after === undefined ? i : after - count + i)
          : after === undefined ? before + 1 + i : before + (after - before) * (i + 1) / (count + 1)
      }
    }
    return known as number[]
  }

  /** What differs from storage. Each change gets the revision it will be stored under. */
  changes(live: T[]): Change<T>[] {
    const result: Change<T>[] = []
    const positions = this.place(live)
    const present = new Set<string>()
    const add = (id: string, track: Track<T>, value?: T) => {
      const json = value && fingerprint(value)
      if (!track.sent || track.sent.json !== json) {
        track.sent = { json, revision: newId() }
        // Until the outcome is known, storage may hold this revision.
        track.lineage.push(track.sent.revision)
      }
      const { revision } = track.sent
      const lineage = track.lineage.filter(item => item !== revision)
      result.push({ id, value, position: track.position, revision, lineage, base: track.base, copyId: track.copyId })
    }
    live.forEach((item, i) => {
      present.add(item.id)
      if (this.settled(item)) return
      let track = this.tracks.get(item.id)
      if (!track) this.tracks.set(item.id, track = { position: positions[i], lineage: [], copyId: newId() })
      add(item.id, track, clone(item))
    })
    for (const [id, track] of this.tracks) if (!present.has(id)) add(id, track)
    return result
  }

  /** What a Pending Save says about the items it doesn't change. */
  kept(changes: Change<T>[]): Kept {
    const changed = new Set(changes.map(change => change.id))
    return Object.fromEntries([...this.tracks].filter(([id]) => !changed.has(id)).map(([id, { lineage, position }]) => [id, [lineage[0], position]]))
  }

  snapshot(live: T[]) {
    return new Map(live.map(item => [item.id, fingerprint(toRaw(item))]))
  }

  track({ value, revision, position }: StoredRecord<T>, lineage: string[] = [], sent?: Track<T>['sent']) {
    this.tracks.set(value.id, { base: value, json: fingerprint(value), position, lineage: [revision, ...lineage], copyId: newId(), sent })
  }

  knows(id: string) {
    return this.tracks.has(id)
  }

  /** Whether this tab loaded or wrote that version of the item. */
  has(id: string, revision: string) {
    return !!this.tracks.get(id)?.lineage.includes(revision)
  }

  untrack(id: string) {
    this.tracks.delete(id)
  }

  /**
   * Show what is stored after this tab sent `sent`. `holders` says which record has
   * each change: its own, that of a move kept beside another, or none when the stored one stands. The
   * user may have gone on editing since `snapshot`. Those edits stay on screen, and
   * the next save compares them with what they were based on.
   */
  follow(live: T[], records: StoredRecord<T>[], snapshot: Map<string, string>, sent: Change<T>[],
    holders: Map<string, string | undefined>, events: FollowEvents<T>) {
    const stored = new Map(records.map(record => [record.value.id, record]))
    const changes = new Map(sent.map(change => [change.id, change]))
    const previous = this.tracks
    const moved = new Set<string>()
    this.tracks = new Map()
    // Revisions given out after this save took its snapshot, such as a Pending Save's.
    const since = (id: string) => {
      const lineage = previous.get(id)?.lineage ?? []
      const change = changes.get(id)
      return lineage.slice(change ? lineage.indexOf(change.revision) + 1 : 1)
    }
    const track = (record: StoredRecord<T>) => {
      const { id } = record.value
      const later = since(id)
      this.track(record, later, later.length ? previous.get(id)?.sent : undefined)
    }
    for (const item of [...live]) {
      const { id } = item
      const [holder, record, change] = [holders.get(id), stored.get(id), changes.get(id)]
      const edited = snapshot.get(id) !== fingerprint(toRaw(item))
      const copy = holder && holder !== id ? stored.get(holder) : undefined
      if (copy) {
        item.id = copy.value.id
        this.track(copy, since(id))
        moved.add(id)
        events.moved(item)
      } else if (edited && holder && record) {
        track(record)
        this.kind.follow(item, change!.value!, record.value)
      } else if (edited) {
        const known = previous.get(id)
        if (known) this.tracks.set(id, known)
      } else if (!record) {
        live.splice(live.indexOf(item), 1)
        events.removed(id)
      } else {
        const before = cuts(item)
        track(record)
        overwrite(item, record.value)
        if (before !== cuts(item)) events.replaced(item)
      }
    }
    for (const record of records) {
      const { id } = record.value
      if (this.tracks.has(id)) continue
      if (snapshot.has(id) && !moved.has(id)) {
        // Deleted here during the save. The next one deletes it, unless another tab changed it.
        if (holders.get(id) === id) track(record)
        else this.tracks.set(id, previous.get(id)!)
        continue
      }
      const index = live.findIndex(item => (this.tracks.get(item.id)?.position ?? -Infinity) > record.position)
      live.splice(index < 0 ? live.length : index, 0, clone(record.value))
      this.track(record)
    }
  }
}

interface FollowEvents<T> {
  /** The edits on screen are in a record of their own now. */
  moved(item: T): void
  removed(id: string): void
  replaced(item: T): void
}
