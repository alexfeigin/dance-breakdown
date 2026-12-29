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

/**
 * What baede6f (29 December 2026) had in the object store `kv`, before records had a version. `Turn` was changed in two
 * tabs, and so was `Drill`, whose folder was then deleted. `Basics` and `Thrown away` came from the old lists, which are
 * still there, and `Thrown away` and `Deleted move` were deleted since. `deletedAt` is an argument because the trash keeps things for 30 days.
 */
export const storedRecords = (deletedAt: number): Record<string, unknown> => structuredClone({
  plans: [{ id: 'kept', title: 'Basics', description: '', video: null, createdAt: 1700000000000, updatedAt: 1700000000000, patterns: [{ id: 'kept-s', title: 'Anchor', notes: '', leaders: '', followers: '', timestamp: null }] }, { id: 'gone', title: 'Thrown away', description: '', video: null, createdAt: 1700000000000, updatedAt: 1700000000000, patterns: [{ id: 'gone-s', title: 'Anchor', notes: '', leaders: '', followers: '', timestamp: null }] }],
  library: [{ id: 'm1', name: 'Pivot', notes: 'Stay low.' }, { id: 'm2', name: 'Deleted move' }],
  'breakdown:kept': { revision: 'id3', history: [], position: -1, value: { id: 'kept', title: 'Basics', description: '', video: null, createdAt: 1700000000000, updatedAt: 1700000000000, patterns: [{ id: 'kept-s', title: 'Anchor', notes: '', leaders: '', followers: '', timestamp: null }], song: '', bpm: null, slug: 'Basics' } },
  'move:m1': { revision: 'id4', history: [], position: 0, value: { id: 'm1', name: 'Pivot' } },
  records: { version: 1, seeded: true, imported: { breakdowns: { gone: { seen: ['d5247d63216ff13fda7ae36b2b1e3b3231fd3ad2deb21af2409958488917f62f'], target: 'gone', revision: 'id2' }, kept: { seen: ['805d6980d64e45034981e4fc1b720fc79ff4b9738ab887e77a67173d80d2f6f6'], target: 'kept', revision: 'id3' } }, library: { m1: { seen: ['c88a7e6fa232ab944d357c203f918dd53b9cc71b181dc67e7d0c7e65cceee8f6'], target: 'm1', revision: 'id4' }, m2: { seen: ['d2160656c5df734489d755ce220044a849d4bcb10aab5c1b06af3e220c4cb507'], target: 'm2', revision: 'id5' } } }, stored: { 'wcs-sequence-planner:pending:id1': ['id54', 'id55'], 'wcs-sequence-planner:pending:id44': ['id65', 'id66'] } },
  'move:m3': { revision: 'id12', history: [], position: 1, value: { id: 'm3', name: 'Slingshot' } },
  'trash:id10': { id: 'id10', deletedAt, breakdowns: [{ revision: 'id2', history: [], position: 0, value: { id: 'gone', title: 'Thrown away', description: '', video: null, createdAt: 1700000000000, updatedAt: 1700000000000, patterns: [{ id: 'gone-s', title: 'Anchor', notes: '', leaders: '', followers: '', timestamp: null }], song: '', bpm: null, slug: 'Thrown_away' } }], folders: [], choices: [] },
  'breakdown:id19': { revision: 'id55', history: ['id26'], position: -2, value: { id: 'id19', slug: 'Turn', folder: ['Lessons'], title: 'Turn', description: 'For Friday', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'turn.mp4' }, patterns: [{ id: 'id17', title: 'Whip', notes: 'Slow https://example.com/whip', leaders: 'Left', followers: 'Right', timestamp: 3.5 }, { id: 'id18', title: 'Tuck', notes: 'From one tab', leaders: '', followers: '', timestamp: null }], createdAt: 1798500000000, updatedAt: 1798500000000 } },
  'folder:id22': { revision: 'id28', history: [], position: 0, value: { id: 'id22', path: ['Empty'] } },
  'folder:id33': { revision: 'id34', history: [], position: 3, value: { id: 'id33', path: ['Lessons'] } },
  'choice:id46': { id: 'id46', of: 'id19', record: { revision: 'id66', history: ['id26'], position: -2, value: { id: 'id19', slug: 'Turn', folder: ['Lessons'], title: 'Turn', description: 'For Friday', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'turn.mp4' }, patterns: [{ id: 'id17', title: 'Whip', notes: 'Slow https://example.com/whip', leaders: 'Left', followers: 'Right', timestamp: 3.5 }, { id: 'id18', title: 'Tuck', notes: 'From the other tab', leaders: '', followers: '', timestamp: null }], createdAt: 1798500000000, updatedAt: 1798500000000 } } },
  'trash:id85': { id: 'id85', deletedAt, folder: ['Archive'], breakdowns: [{ revision: 'id54', history: ['id24'], position: -3, value: { id: 'id21', slug: 'Drill', folder: ['Archive', 'March'], title: 'Drill', description: '', song: '', bpm: null, video: null, patterns: [{ id: 'id20', title: 'Roll', notes: 'Drill, one tab', leaders: '', followers: '', timestamp: 1 }], createdAt: 1798500000000, updatedAt: 1798500000000 } }], folders: [{ revision: 'id30', history: [], position: 1, value: { id: 'id29', path: ['Archive'] } }, { revision: 'id32', history: [], position: 2, value: { id: 'id31', path: ['Archive', 'March'] } }], choices: [{ id: 'id45', of: 'id21', record: { revision: 'id65', history: ['id24'], position: -3, value: { id: 'id21', slug: 'Drill', folder: ['Archive', 'March'], title: 'Drill', description: '', song: '', bpm: null, video: null, patterns: [{ id: 'id20', title: 'Roll', notes: 'Drill, other tab', leaders: '', followers: '', timestamp: 1 }], createdAt: 1798500000000, updatedAt: 1798500000000 } } }] },
})

/** The Pending Save of a tab that closed right after that, with a note in `Basics` and the folder `Unsaved`. */
export const recordsPendingSave = () => ({ key: 'wcs-sequence-planner:pending:id1', raw: JSON.stringify({ plans: [{ id: 'id19', slug: 'Turn', folder: ['Lessons'], title: 'Turn', description: 'For Friday', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'turn.mp4' }, patterns: [{ id: 'id17', title: 'Whip', notes: 'Slow https://example.com/whip', leaders: 'Left', followers: 'Right', timestamp: 3.5 }, { id: 'id18', title: 'Tuck', notes: 'From one tab', leaders: '', followers: '', timestamp: null }], createdAt: 1798500000000, updatedAt: 1798500000000 }, { id: 'kept', title: 'Basics', description: '', video: null, createdAt: 1700000000000, updatedAt: 1700000000000, patterns: [{ id: 'kept-s', title: 'Anchor', notes: 'Never stored', leaders: '', followers: '', timestamp: null }], song: '', bpm: null, slug: 'Basics' }], library: [{ id: 'm1', name: 'Pivot' }, { id: 'm3', name: 'Slingshot' }], folders: [{ id: 'id22', path: ['Empty'] }, { id: 'id33', path: ['Lessons'] }, { id: 'id92', path: ['Lessons', 'Unsaved'] }], changes: { breakdowns: [{ id: 'kept', position: -1, revision: 'id93', lineage: ['id3'], base: { id: 'kept', title: 'Basics', description: '', video: null, createdAt: 1700000000000, updatedAt: 1700000000000, patterns: [{ id: 'kept-s', title: 'Anchor', notes: '', leaders: '', followers: '', timestamp: null }], song: '', bpm: null, slug: 'Basics' }, copyId: 'id87' }], library: [], folders: [{ id: 'id92', position: 4, revision: 'id95', lineage: [], copyId: 'id94' }] }, kept: { breakdowns: { id19: ['id55', -2] }, library: { m1: ['id4', 0], m3: ['id12', 1] }, folders: { id22: ['id28', 0], id33: ['id34', 3] } } }) })

/** The backup of that tab. A version that waits for a choice is a Breakdown of its own in it. */
export const recordsBackup = () => structuredClone({ app: 'wcs-sequence-planner', schemaVersion: 1, kind: 'backup', exportedAt: '2026-12-28T23:20:02.000Z', plans: [{ id: 'id19', slug: 'Turn', folder: ['Lessons'], title: 'Turn', description: 'For Friday', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'turn.mp4' }, patterns: [{ id: 'id17', title: 'Whip', notes: 'Slow https://example.com/whip', leaders: 'Left', followers: 'Right', timestamp: 3.5 }, { id: 'id18', title: 'Tuck', notes: 'From one tab', leaders: '', followers: '', timestamp: null }], createdAt: 1798500000000, updatedAt: 1798500000000 }, { id: 'kept', title: 'Basics', description: '', video: null, createdAt: 1700000000000, updatedAt: 1700000000000, patterns: [{ id: 'kept-s', title: 'Anchor', notes: 'Never stored', leaders: '', followers: '', timestamp: null }], song: '', bpm: null, slug: 'Basics' }, { id: 'id96', slug: 'Turn_other_version', folder: ['Lessons'], title: 'Turn (other version)', description: 'For Friday', song: 'Lucy', bpm: 96, video: { kind: 'local', fileName: 'turn.mp4' }, patterns: [{ id: 'id97', title: 'Whip', notes: 'Slow https://example.com/whip', leaders: 'Left', followers: 'Right', timestamp: 3.5 }, { id: 'id98', title: 'Tuck', notes: 'From the other tab', leaders: '', followers: '', timestamp: null }], createdAt: 1798500000000, updatedAt: 1798500000000 }], library: [{ id: 'm1', name: 'Pivot' }, { id: 'm3', name: 'Slingshot' }], folders: [['Empty'], ['Lessons'], ['Lessons', 'Unsaved']] })
