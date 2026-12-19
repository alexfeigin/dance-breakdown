import type { Plan } from './types'
import { formatTime } from './time'

function bulletLines(text: string): string {
  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => (/^[-*]\s/.test(line) ? line : '- ' + line))
    .join('\n')
}

/** Markdown rendition of a plan; matches the original mockup's "Copy full plan" format. */
export function formatPlan(plan: Plan): string {
  const head = ['# ' + (plan.title.trim() || 'Untitled plan')]
  if (plan.description.trim()) head.push(plan.description.trim())
  if (plan.video?.kind === 'youtube') head.push('Video: ' + plan.video.url)
  const patterns = plan.patterns.map((item, index) => {
    const time = item.timestamp != null ? ` (${formatTime(item.timestamp)})` : ''
    const parts = ['### ' + (index + 1) + '. ' + (item.title.trim() || 'Untitled pattern') + time]
    const notes = bulletLines(item.notes)
    if (notes) parts.push(notes)
    if (item.leaders.trim()) parts.push('**Leaders:**\n' + item.leaders.trim())
    if (item.followers.trim()) parts.push('**Followers:**\n' + item.followers.trim())
    return parts.join('\n\n')
  })
  return [...head, ...patterns].join('\n\n')
}

export function fileSlug(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'plan'
  )
}
