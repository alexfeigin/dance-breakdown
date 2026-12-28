import type { Breakdown } from './types'
import { formatTime } from '../video/time'
import { breakdownTitle, segmentTitle } from '../wording'

/** The lines of a note, without the bullets that someone typed. The page adds its own. */
export const noteLines = (text: string) => text.split(/\r?\n/).map(line => line.trim().replace(/^[-*]\s+/, '')).filter(Boolean)

function bulletLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => (/^[-*]\s/.test(line) ? line : '- ' + line))
    .join('\n')
}

/** Markdown rendition of a Breakdown; in the format of the original mockup. */
export function formatBreakdown(breakdown: Breakdown): string {
  const head = ['# ' + breakdownTitle(breakdown.title).trim()]
  const song = songLine(breakdown)
  if (song) head.push(song)
  if (breakdown.description.trim()) head.push(breakdown.description.trim())
  const segments = breakdown.patterns.map((item, index) => {
    const time = item.timestamp != null ? ` (${formatTime(item.timestamp, false)})` : ''
    const parts = ['### ' + (index + 1) + '. ' + segmentTitle(item.title).trim() + time]
    const notes = bulletLines(item.notes)
    if (notes) parts.push(notes)
    if (item.leaders.trim()) parts.push('**Leaders:**\n' + item.leaders.trim())
    if (item.followers.trim()) parts.push('**Followers:**\n' + item.followers.trim())
    return parts.join('\n\n')
  })
  return [...head, ...segments].join('\n\n')
}

/** "Song: X (96 BPM)", "Tempo: 96 BPM", or '' */
export function songLine(breakdown: Pick<Breakdown, 'song' | 'bpm'>): string {
  const song = breakdown.song.trim()
  const bpm = breakdown.bpm ? `${breakdown.bpm} BPM` : ''
  if (song) return `Song: ${song}` + (bpm ? ` (${bpm})` : '')
  return bpm ? `Tempo: ${bpm}` : ''
}

export function fileSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'breakdown'
  )
}
