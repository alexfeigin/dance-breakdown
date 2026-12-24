import { describe, expect, it } from 'vitest'
import { formatTime, parseTime } from '../time'
import { canonicalYouTubeUrl, parseYouTube } from '../youtube'
import { fileSlug, formatBreakdown, songLine } from '../markdown'
import { exportBackup, exportBreakdown, normalizeBpm, parseImport } from '../transfer'
import { makePattern, makeBreakdown, seedLibrary } from '../seed'
import { legacySampleBreakdowns } from './legacySample'

describe('time', () => {
  it('formats seconds', () => {
    expect(formatTime(0)).toBe('00:00.00')
    expect(formatTime(83.9)).toBe('01:23.90')
    expect(formatTime(59.999)).toBe('01:00.00')
    expect(formatTime(5999.99)).toBe('99:59.99')
    expect(formatTime(6000)).toBe('1:40:00.00')
    expect(formatTime(83.9, false)).toBe('1:23')
    expect(formatTime(3723, false)).toBe('1:02:03')
  })
  it('parses many forms', () => {
    expect(parseTime('1:23')).toBe(83)
    expect(parseTime('01:02:03')).toBe(3723)
    expect(parseTime('83')).toBe(83)
    expect(parseTime('83s')).toBe(83)
    expect(parseTime('1m23s')).toBe(83)
    expect(parseTime('1h2m3s')).toBe(3723)
    expect(parseTime('01:23.45')).toBe(83.45)
    expect(parseTime('1:23.456')).toBe(83.46)
    expect(parseTime('83.25')).toBe(83.25)
    expect(parseTime('1m23.5s')).toBe(83.5)
    expect(parseTime('1:02:03.5')).toBe(3723.5)
    expect(parseTime(formatTime(1234.56))).toBe(1234.56)
    expect(parseTime('1.5:00')).toBeNull()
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

describe('formatBreakdown', () => {
  it('matches the original mockup format', () => {
    const breakdown = makeBreakdown({
      title: 'WCS Lesson Plan: Footwork Variations',
      patterns: [
        makePattern({ title: 'Starter step', notes: 'One-foot crawl.' }),
        makePattern({ title: 'Inside turn', notes: 'Delayed 1.\n- already bulleted\n\n  Finish back-to-back.  ', leaders: 'Prep early', followers: '' }),
        makePattern({ title: '  ', notes: '' }),
      ],
    })
    expect(formatBreakdown(breakdown)).toBe(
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
    const breakdown = makeBreakdown({
      title: 'T',
      description: 'Intermediate',
      video: { kind: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' },
      patterns: [makePattern({ title: 'Whip', timestamp: 75 })],
    })
    expect(formatBreakdown(breakdown)).toBe('# T\n\nIntermediate\n\nVideo: https://youtu.be/dQw4w9WgXcQ\n\n### 1. Whip (1:15)')
  })
  it('includes the song and tempo', () => {
    const breakdown = makeBreakdown({ title: 'T', song: 'Leave the Door Open – Silk Sonic', bpm: 74, description: 'D' })
    expect(formatBreakdown(breakdown)).toBe('# T\n\nSong: Leave the Door Open – Silk Sonic (74 BPM)\n\nD')
    expect(songLine({ song: '', bpm: 96 })).toBe('Tempo: 96 BPM')
    expect(songLine({ song: '  ', bpm: null })).toBe('')
  })
  it('makes file slugs', () => {
    expect(fileSlug('WCS Lesson Plan: Footwork!')).toBe('wcs-lesson-plan-footwork')
    expect(fileSlug('***')).toBe('breakdown')
  })
})

describe('import / export', () => {
  it('round-trips a full backup with fresh ids', () => {
    const breakdowns = legacySampleBreakdowns()
    const library = seedLibrary()
    const result = parseImport(JSON.parse(JSON.stringify(exportBackup(breakdowns, library, []))))
    expect(result.breakdowns).toHaveLength(1)
    expect(result.breakdowns[0].title).toBe(breakdowns[0].title)
    expect(result.breakdowns[0].patterns.map(p => p.notes)).toEqual(breakdowns[0].patterns.map(p => p.notes))
    expect(result.breakdowns[0].id).not.toBe(breakdowns[0].id)
    expect(result.library.map(e => e.name)).toEqual(library.map(e => e.name))
  })
  it('round-trips a single breakdown including video', () => {
    const breakdown = makeBreakdown({ title: 'X', video: { kind: 'local', fileName: 'a.mp4' }, patterns: [makePattern({ title: 'A', timestamp: 3 })] })
    const yt = parseImport({ app: 'wcs-sequence-planner', schemaVersion: 1, plans: [{ ...breakdown, video: { kind: 'youtube', url: 'youtu.be/dQw4w9WgXcQ' } }] })
    expect(yt.breakdowns[0].video).toEqual({ kind: 'youtube', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', videoId: 'dQw4w9WgXcQ' })
    const result = parseImport(JSON.parse(JSON.stringify(exportBreakdown(breakdown))))
    expect(result.breakdowns[0].video).toEqual({ kind: 'local', fileName: 'a.mp4' })
    expect(result.breakdowns[0].patterns[0].timestamp).toBe(3)
  })
  it('keeps song and tempo, and defaults them for older files', () => {
    const breakdown = makeBreakdown({ title: 'S', song: 'Song – Artist', bpm: 96 })
    const back = parseImport(JSON.parse(JSON.stringify(exportBreakdown(breakdown))))
    expect(back.breakdowns[0]).toMatchObject({ song: 'Song – Artist', bpm: 96 })
    const old = parseImport({ app: 'wcs-sequence-planner', schemaVersion: 1, plans: [{ title: 'Old', patterns: [] }] })
    expect(old.breakdowns[0]).toMatchObject({ song: '', bpm: null })
  })
  it('normalises BPM', () => {
    expect(normalizeBpm('96')).toBe(96)
    expect(normalizeBpm(95.6)).toBe(96)
    expect(normalizeBpm('fast')).toBeNull()
    expect(normalizeBpm(5)).toBeNull()
    expect(normalizeBpm(1000)).toBeNull()
    expect(normalizeBpm(undefined)).toBeNull()
  })
  it('accepts the legacy mockup array', () => {
    const legacy = [{ title: 'Starter step', notes: 'One-foot crawl.', leaders: '', followers: 'x' }]
    const result = parseImport(legacy)
    expect(result.breakdowns[0].patterns[0]).toMatchObject({ title: 'Starter step', followers: 'x', timestamp: null })
  })
  it('rejects junk', () => {
    expect(() => parseImport({ foo: 1 })).toThrow()
    expect(() => parseImport([])).toThrow()
    expect(() => parseImport([{ notes: 'no title' }])).toThrow()
    expect(() => parseImport({ app: 'wcs-sequence-planner', schemaVersion: 99, plans: [] })).toThrow(/newer/)
    expect(() => parseImport({ app: 'wcs-sequence-planner', schemaVersion: 1, plans: [{ title: 'x' }] })).toThrow()
  })
})
