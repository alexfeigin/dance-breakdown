import { describe, expect, it } from 'vitest'
import { tidyText } from '../autocap'

describe('tidyText', () => {
  it.each([
    ['one-foot crawl.', 'One-foot crawl.'],
    ['delayed 1. finish back-to-back! then? anchor', 'Delayed 1. Finish back-to-back! Then? Anchor'],
    ['first line\nsecond line', 'First line\nSecond line'],
    ['- bullet point\n* star point\n1. numbered\n2) other', '- Bullet point\n* Star point\n1. Numbered\n2) Other'],
    ['  indented line', '  Indented line'],
    ['he said "go." then', 'He said "go." Then'],
    ['ends here. (and this)', 'Ends here. (And this)'],
    // abbreviations and ellipses
    ['use e.g. a sugar push', 'Use e.g. a sugar push'],
    ['i.e. the leader', 'I.e. the leader'],
    ['sugar push vs. tuck turn', 'Sugar push vs. tuck turn'],
    ['wait... then go', 'Wait... then go'],
    ['approx. two counts', 'Approx. two counts'],
    // standalone i
    ['i think i can', 'I think I can'],
    ["when i'm ready i'll lead, i've done it, i'd say", "When I'm ready I'll lead, I've done it, I'd say"],
    ['in it, hi, ski, i-turn', 'In it, hi, ski, I-turn'],
    ['so do i. next', 'So do I. Next'],
    // never touched
    ['& 5 & 6', '& 5 & 6'],
    ['4 &, ronde on 5', '4 &, ronde on 5'],
    ['Already Capitalised. ALL CAPS', 'Already Capitalised. ALL CAPS'],
    ['see https://youtu.be/abc?t=1. i like it', 'See https://youtu.be/abc?t=1. I like it'],
    ['link www.example.com/i/x', 'Link www.example.com/i/x'],
    ['', ''],
    ['\n\n', '\n\n'],
  ])('%j', (input, expected) => {
    expect(tidyText(input)).toBe(expected)
  })
  it('is idempotent', () => {
    const once = tidyText('i think. so do i... e.g. this')
    expect(tidyText(once)).toBe(once)
  })
})
