/** Where a Breakdown's tile is: in this browser or in Google Drive. */
export type Place = 'browser' | 'drive'
export type BreakdownAction = 'open' | 'view' | 'print' | 'duplicate' | 'export' | 'delete' | 'save' | 'share' | 'move'
interface Item { action: BreakdownAction; label: string }

/** Every Breakdown offers these, with these names and in this order, wherever it is saved. */
const common: Item[] = [
  { action: 'open', label: 'Open' },
  { action: 'view', label: 'View mode' },
  { action: 'print', label: 'Printable handout' },
  { action: 'duplicate', label: 'Duplicate' },
  { action: 'export', label: 'Export (.json)' },
]
const move: Item = { action: 'move', label: 'Move to folder' }
/** What means something in one place only, and what follows it. */
const extras: Record<Place, Item[]> = {
  browser: [{ action: 'save', label: 'Save to Google Drive' }, move],
  drive: [{ action: 'share', label: 'Share' }, move],
}

export function breakdownActions(place: Place): Item[] {
  return [...common, ...extras[place], { action: 'delete', label: 'Delete' }]
}
