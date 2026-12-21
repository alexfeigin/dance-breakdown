// These names are part of the legacy browser storage format.
export const databaseName = 'wcs-sequence-planner'
const legacyPrefix = databaseName + ':'
export const pendingKey = legacyPrefix + 'pending'
export const settingsKey = legacyPrefix + 'settings'
export const drivePrefix = legacyPrefix + 'drive:'
