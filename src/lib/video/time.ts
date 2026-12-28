/** Round to hundredths of a second, the precision timestamps are kept at. */
export function roundTime(seconds: number): number {
  return Math.round(Math.max(0, seconds) * 100) / 100
}

/**
 * Format seconds as mm:ss.cc (h:mm:ss.cc from 100 minutes on).
 * With `precise` false, drop the hundredths and use the shorter m:ss / h:mm:ss,
 * which reads better on handouts.
 */
export function formatTime(seconds: number, precise = true): string {
  if (!precise) {
    const total = Math.floor(Math.max(0, seconds))
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const ss = String(total % 60).padStart(2, '0')
    return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
  }
  const cs = Math.round(Math.max(0, seconds) * 100)
  const secs = ((cs % 6000) / 100).toFixed(2).padStart(5, '0')
  const minutes = Math.floor(cs / 6000)
  if (minutes < 100) return `${String(minutes).padStart(2, '0')}:${secs}`
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}:${secs}`
}

/**
 * Parse "1:23", "01:23.45", "01:02:03.5", "83", "83.25", "83s", "1m23.5s" or "1h2m3s"
 * into seconds, rounded to hundredths. Returns null for anything unparseable.
 */
export function parseTime(input: string): number | null {
  const text = input.trim().toLowerCase()
  if (!text) return null
  if (/^\d+(\.\d+)?s?$/.test(text)) return roundTime(Number.parseFloat(text))
  const units = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?$/.exec(text)
  if (units && (units[1] || units[2] || units[3])) {
    return roundTime(Number(units[1] ?? 0) * 3600 + Number(units[2] ?? 0) * 60 + Number(units[3] ?? 0))
  }
  const parts = text.split(':')
  if (parts.length < 2 || parts.length > 3) return null
  const last = parts.length - 1
  if (parts.some((p, i) => !(i === last ? /^\d+(\.\d+)?$/ : /^\d+$/).test(p))) return null
  const nums = parts.map(Number)
  if (nums.slice(1).some(n => n >= 60)) return null
  return roundTime(nums.reduce((acc, n) => acc * 60 + n, 0))
}
