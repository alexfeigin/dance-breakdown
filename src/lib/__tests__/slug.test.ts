import { describe, expect, it } from 'vitest'
import { isNamed, slugify, uniqueSlug } from '../slug'

describe('slugify', () => {
  it('turns spaces into underscores and drops non-URL characters', () => {
    expect(slugify('WCS Lesson Plan: Footwork Variations')).toBe('WCS_Lesson_Plan_Footwork_Variations')
    expect(slugify('  Sugar   push (beginners)!  ')).toBe('Sugar_push_beginners')
    expect(slugify('Café – Whip')).toBe('Cafe_Whip')
    expect(slugify('already_ok-slug')).toBe('already_ok-slug')
  })
  it('returns empty when nothing usable is left', () => {
    expect(slugify('***')).toBe('')
    expect(slugify('שיעור')).toBe('')
  })
})

describe('uniqueSlug', () => {
  it('keeps a free slug and numbers a taken one, ignoring case', () => {
    expect(uniqueSlug('Whip', [])).toBe('Whip')
    expect(uniqueSlug('Whip', ['whip'])).toBe('Whip_2')
    expect(uniqueSlug('Whip', ['Whip', 'WHIP_2'])).toBe('Whip_3')
    expect(uniqueSlug('', [])).toBe('breakdown')
  })
})

describe('isNamed', () => {
  it('does not count blank or the default title, also as it was spelled before #24', () => {
    expect(isNamed('  ')).toBe(false)
    expect(isNamed('New Breakdown')).toBe(false)
    expect(isNamed('New breakdown')).toBe(false)
    expect(isNamed('Footwork')).toBe(true)
  })
})
