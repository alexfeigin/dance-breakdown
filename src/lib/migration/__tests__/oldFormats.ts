/*
 * Data as earlier releases stored it, made by running their own code. Never make these with today's functions, which
 * would change them along with the app. Each function returns a new object.
 */

const segment = { id: 's1', title: 'Starter step', notes: 'One-foot crawl.', leaders: 'Lead the crawl.', followers: 'Free leg stays active.', timestamp: 6 }
const breakdown = {
  id: 'old-1', title: 'Footwork', description: 'Saved by an early version.', video: { kind: 'local', fileName: 'lesson.mp4' },
  patterns: [segment], createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
}

/** A backup of 5c7c8dc (19 December 2026), before songs, tempo and URLs, and when moves had notes. */
export const firstBackup = () => structuredClone({
  app: 'wcs-sequence-planner', schemaVersion: 1, kind: 'backup', exportedAt: '2023-11-14T22:13:20.000Z', plans: [breakdown],
  library: [{ id: 'l1', name: 'Footwork drill', notes: 'Stay low.' }],
})

/** The Pending Save of one tab, of 9440546 (22 December 2026), before folders. Both items are new. */
export const tabPendingSave = () => JSON.stringify({
  plans: [{ ...breakdown, slug: 'Footwork', song: '', bpm: null }], library: [{ id: 'l1', name: 'Footwork drill' }],
  changes: {
    breakdowns: [{ id: 'old-1', position: 0, revision: '26eee852', lineage: [], copyId: '0bd7b945' }],
    library: [{ id: 'l1', position: 0, revision: 'ca09b78d', lineage: [], copyId: '5f788824' }],
  },
  kept: { breakdowns: {}, library: {} },
})
