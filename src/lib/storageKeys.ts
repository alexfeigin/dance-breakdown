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
