import { describe, expect, it } from 'vitest'
import { formatTime, parseTime } from '../time'
import { canonicalYouTubeUrl, parseYouTube } from '../youtube'
import { fileSlug, formatPlan } from '../markdown'
import { exportBackup, exportPlan, parseImport } from '../transfer'
import { makePattern, makePlan, seedLibrary, seedPlans } from '../seed'

describe('time', () => {
  it('formats seconds', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(83.9)).toBe('1:23')
    expect(formatTime(3723)).toBe('1:02:03')
  })
  it('parses many forms', () => {
    expect(parseTime('1:23')).toBe(83)
    expect(parseTime('01:02:03')).toBe(3723)
    expect(parseTime('83')).toBe(83)
    expect(parseTime('83s')).toBe(83)
    expect(parseTime('1m23s')).toBe(83)
    expect(parseTime('1h2m3s')).toBe(3723)
    expect(parseTime('')).toBeNull()
    expect(parseTime('1:75')).toBeNull()
    expect(parseTime('abc')).toBeNull()
  })
})

describe('parseYouTube', () => {
  const id = 'dQw4w9WgXcQ'
  it.each([
    [`https://www.youtube.com/watch?v=${id}`, null],
    [`https://youtu.be/${id}?t=42`, 42],
    [`youtube.com/shorts/${id}`, null],
    [`https://m.youtube.com/watch?v=${id}&t=1m5s`, 65],
    [`https://www.youtube.com/embed/${id}?start=10`, 10],
    [id, null],
  ])('%s', (url, start) => {
    expect(parseYouTube(url)).toEqual({ videoId: id, start })
  })
  it('builds canonical URLs', () => {
    expect(canonicalYouTubeUrl(parseYouTube(`youtube.com/shorts/${id}`)!)).toBe(`https://www.youtube.com/watch?v=${id}`)
    expect(canonicalYouTubeUrl(parseYouTube(`https://youtu.be/${id}?t=42`)!)).toBe(`https://www.youtube.com/watch?v=${id}&t=42s`)
  })
  it('rejects non-YouTube links', () => {
    expect(parseYouTube('https://vimeo.com/123')).toBeNull()
    expect(parseYouTube('not a url')).toBeNull()
    expect(parseYouTube('https://www.youtube.com/watch?v=short')).toBeNull()
  })
})

describe('formatPlan', () => {
  it('matches the original mockup format', () => {
    const plan = makePlan({
      title: 'WCS Lesson Plan: Footwork Variations',
      patterns: [
        makePattern({ title: 'Starter step', notes: 'One-foot crawl.' }),
        makePattern({ title: 'Inside turn', notes: 'Delayed 1.\n- already bulleted\n\n  Finish back-to-back.  ', leaders: 'Prep early', followers: '' }),
        makePattern({ title: '  ', notes: '' }),
      ],
    })
    expect(formatPlan(plan)).toBe(
      [
        '# WCS Lesson Plan: Footwork Variations',
        '### 1. Starter step',
        '- One-foot crawl.',
        '### 2. Inside turn',
        '- Delayed 1.\n- already bulleted\n- Finish back-to-back.',
        '**Leaders:**\nPrep early',
        '### 3. Untitled pattern',
      ].join('\n\n'),
    )
  })
  it('includes description, video link and timestamps', () => {
    const plan = makePlan({
      title: 'T',
      description: 'Intermediate',
      video: { kind: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
      patterns: [makePattern({ title: 'Whip', timestamp: 75 })],
    })
    expect(formatPlan(plan)).toBe('# T\n\nIntermediate\n\nVideo: https://youtu.be/dQw4w9WgXcQ\n\n### 1. Whip (1:15)')
  })
  it('makes file slugs', () => {
    expect(fileSlug('WCS Lesson Plan: Footwork!')).toBe('wcs-lesson-plan-footwork')
    expect(fileSlug('***')).toBe('plan')
  })
})

describe('import / export', () => {
  it('round-trips a full backup with fresh ids', () => {
    const plans = seedPlans()
    const library = seedLibrary()
    const result = parseImport(JSON.parse(JSON.stringify(exportBackup(plans, library))))
    expect(result.plans).toHaveLength(1)
    expect(result.plans[0].title).toBe(plans[0].title)
    expect(result.plans[0].patterns.map(p => p.notes)).toEqual(plans[0].patterns.map(p => p.notes))
    expect(result.plans[0].id).not.toBe(plans[0].id)
    expect(result.library.map(e => e.name)).toEqual(library.map(e => e.name))
  })
  it('round-trips a single plan including video', () => {
    const plan = makePlan({ title: 'X', video: { kind: 'local', fileName: 'a.mp4' }, patterns: [makePattern({ title: 'A', timestamp: 3 })] })
    const yt = parseImport({ app: 'wcs-sequence-planner', schemaVersion: 1, plans: [{ ...plan, video: { kind: 'youtube', url: 'youtu.be/dQw4w9WgXcQ' } }] })
    expect(yt.plans[0].video).toEqual({ kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' })
    const result = parseImport(JSON.parse(JSON.stringify(exportPlan(plan))))
    expect(result.plans[0].video).toEqual({ kind: 'local', fileName: 'a.mp4' })
    expect(result.plans[0].patterns[0].timestamp).toBe(3)
  })
  it('accepts the legacy mockup array', () => {
    const legacy = [{ title: 'Starter step', notes: 'One-foot crawl.', leaders: '', followers: 'x' }]
    const result = parseImport(legacy)
    expect(result.plans[0].patterns[0]).toMatchObject({ title: 'Starter step', followers: 'x', timestamp: null })
  })
  it('rejects junk', () => {
    expect(() => parseImport({ foo: 1 })).toThrow()
    expect(() => parseImport([])).toThrow()
    expect(() => parseImport([{ notes: 'no title' }])).toThrow()
    expect(() => parseImport({ app: 'wcs-sequence-planner', schemaVersion: 99, plans: [] })).toThrow(/newer/)
    expect(() => parseImport({ app: 'wcs-sequence-planner', schemaVersion: 1, plans: [{ title: 'x' }] })).toThrow()
  })
})
