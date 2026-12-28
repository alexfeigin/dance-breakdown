// These names are part of the legacy browser storage format.
export const databaseName = 'wcs-sequence-planner'
const legacyPrefix = databaseName + ':'
export const pendingKey = legacyPrefix + 'pending'
export const settingsKey = legacyPrefix + 'settings'
export const openFolderKey = legacyPrefix + 'folder'
export const drivePrefix = legacyPrefix + 'drive:'
// Drive listings and previews remembered per account (ADR 0002). Separate from
// Local Breakdowns, so backup, import and reset never see it.
export const driveCacheDatabase = 'dance-breakdown-drive'
// Work with Drive that isn't finished, and the video files it still has to send. Apart from each other, because every
// change of a record reads all records. Apart from the rest, because it outlives Disconnect.
export const workDatabase = 'dance-breakdown-work'
export const workFilesDatabase = 'dance-breakdown-work-files'
